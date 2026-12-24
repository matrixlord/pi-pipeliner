// Verifies that running validator scripts are stopped when pi quits: a child
// process with the real prompt.ts and the mocked SDK quits while they run.
//
// Run via run-tests.sh (requires the mock hooks).

import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function stops(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && isRunning(pid); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return !isRunning(pid);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validator-quit-"));
for (const name of ["first", "second"]) fs.writeFileSync(path.join(dir, `${name}.sh`), `echo $$ > ${name}.pid; exec sleep 20\n`);
fs.writeFileSync(path.join(dir, "done.sh"), "exit 0\n");

console.log("pi quits while validators run");
try {
  const script = `
    import { ChildProcess } from "node:child_process";
    import * as fs from "node:fs";
    import { runValidatorScript } from ${JSON.stringify(new URL("../executor/prompt.ts", import.meta.url).href)};
    const { kill } = ChildProcess.prototype;
    let killed = 0;
    ChildProcess.prototype.kill = function (signal) { killed++; return kill.call(this, signal); };
    process.on("exit", () => fs.writeFileSync("killed", String(killed)));
    runValidatorScript("first.sh", "answer");
    runValidatorScript("second.sh", "answer");
    await runValidatorScript("done.sh", "answer");
    const written = (name) => fs.existsSync(name) && fs.readFileSync(name, "utf8").endsWith("\\n");
    while (!["first.pid", "second.pid"].every(written)) await new Promise((resolve) => setTimeout(resolve, 20));
    process.exit(0);
  `;
  const hooks = new URL("./mocks/hooks.mjs", import.meta.url).href;
  const quit = spawnSync(process.execPath, ["--no-warnings", "--experimental-loader", hooks, "--experimental-strip-types", "--input-type=module", "-e", script], { cwd: dir, timeout: 10_000, encoding: "utf8" });
  const pids = ["first.pid", "second.pid"].map((name) => Number(fs.readFileSync(path.join(dir, name), "utf8")));
  const stopped = await Promise.all(pids.map(stops));
  for (const pid of pids) if (isRunning(pid)) process.kill(pid);
  assert(quit.status === 0 && stopped.every(Boolean), `every running validator stopped ${quit.stderr}`);
  assert(fs.readFileSync(path.join(dir, "killed"), "utf8") === "2", "finished validators are not kept");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
