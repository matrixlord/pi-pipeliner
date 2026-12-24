// Verifies that the text a validator script prints is returned undamaged and
// that only exit code 0 is returned as 0, and that a rejection always has a
// text: imports the real prompt.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the mock hooks).

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runValidatorScript } from "../executor/prompt.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validator-output-"));

function run(script: string): Promise<{ exitCode: number; stdout: string }> {
  const file = path.join(dir, "check.sh");
  fs.writeFileSync(file, script);
  return runValidatorScript(file, "answer");
}

async function outputOf(script: string): Promise<string> {
  return (await run(script)).stdout;
}

const split = (fd: number) => `printf '\\342\\202' >&${fd}; sleep 0.2; printf '\\254' >&${fd}\n`;

console.log("Validator output: character split between two chunks");

assert(await outputOf(split(1)) === "€", "kept whole in stdout");
assert(await outputOf(split(2)) === "€", "kept whole in stderr");

console.log("\nValidator exit code");

{
  const killed = await run("echo bad; kill -9 $$");
  assert(killed.exitCode === 1 && killed.stdout === "bad", `killed by a signal: rejected, printed text kept (${killed.exitCode}, ${killed.stdout})`);
  const crashed = await run("exec python3 -c 'import os; os.abort()'");
  assert(crashed.exitCode === 1, `crash of a script started with exec: rejected (${crashed.exitCode})`);
  assert((await run("exit 0")).exitCode === 0, "exit 0 kept");
  assert((await run("exit 3")).exitCode === 3, "exit 3 kept");
}

console.log("\nValidator that prints nothing");

{
  const rejected = "Your answer was rejected by a validation script. Correct it and answer again.";
  assert(await outputOf("grep -q DONE") === rejected, "rejection: standard message");
  assert(await outputOf("echo '  '; exit 1") === rejected, "rejection with blank text: standard message");
  assert(await outputOf("kill -9 $$") === rejected, "killed by a signal: standard message");
  assert(await outputOf("exit 0") === "", "accepted: no text");
}

console.log("\nValidator that prints too much");

{
  const LIMIT = 50_000_000;
  const STOPPED = "The validation script printed too much text and was stopped.";
  const print = (count: number, fd = 1) => `head -c ${count} /dev/zero | tr '\\0' x >&${fd}\n`;

  for (const [name, script] of [["stdout", "yes bad"], ["stderr", "yes bad >&2"], ["both", "yes bad & yes bad >&2"], ["stdout before a long wait", "yes bad | head -c 60000000; exec sleep 20"]]) {
    const pidFile = path.join(dir, "pid");
    const endless = await run(`echo $$ > '${pidFile}'\n${script}\nexit 0`);
    assert(endless.exitCode === 1 && endless.stdout === STOPPED, `endless ${name}: stopped and rejected`);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    let running = true;
    for (let i = 0; i < 50 && running; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try { process.kill(pid, 0); } catch { running = false; }
    }
    assert(!running, `endless ${name}: script no longer runs`);
  }

  const kept = await run(`${print(LIMIT - 10)}${print(10, 2)}exit 3`);
  assert(kept.exitCode === 3 && kept.stdout.length === LIMIT, "text up to the limit kept, with the exit code");
  const above = await run(`${print(LIMIT - 10)}${print(11, 2)}exit 0`);
  assert(above.exitCode === 1 && above.stdout === STOPPED, "one character more, over both streams: rejected, also with exit 0");
}

fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
