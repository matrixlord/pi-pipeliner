// Tests that /pipe accepts any whitespace around --debug: pi passes everything after the first space of the command.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import extension from "../index.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-debug-flag-")));
const pipelines = path.join(dir, ".pi", "pipelines");
const plugin = path.join(dir, ".pi", "extensions", "pipeliner-ok");
fs.mkdirSync(pipelines, { recursive: true });
fs.mkdirSync(plugin, { recursive: true });
fs.writeFileSync(path.join(plugin, "index.mjs"), `export const executor = { type: "ok", execute: async (step, ctx) => { globalThis.__prompt = ctx.variables["user:prompt"]; return { stepId: step.id, output: "", timestamp: 0 }; } };\n`);
fs.writeFileSync(path.join(pipelines, "hi.json"), JSON.stringify([{ id: "a", type: "ok" }]));

let handler: any;
extension({ on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
const cwd = process.cwd();
process.chdir(dir);

async function run(args: string) {
  (globalThis as any).__prompt = undefined;
  const ui = { notify() {}, setWorkingMessage() {}, setWidget() {} };
  const result = await handler(args, { ui, cwd: dir, isIdle: () => true, isProjectTrusted: () => true });
  return { ...result, debug: /Full debug log: /.test(result.report ?? ""), prompt: (globalThis as any).__prompt };
}

console.log("Whitespace around --debug");
try {
  const runs: Array<[string, boolean, string]> = [
    ["--debug hi", true, ""],
    [" --debug hi a b", true, "a b"],
    ["--debug  hi a  b", true, "a b"],
    ["--debug\thi", true, ""],
    ["\n--debug\nhi a", true, "a"],
    ["hi", false, ""],
    [" hi a", false, "a"],
    ["hi --debug", false, "--debug"],
  ];
  for (const [args, debug, prompt] of runs) {
    const result = await run(args);
    assert(result.success === true && result.debug === debug && result.prompt === prompt, `${JSON.stringify(args)}: ${debug ? "debug" : "normal"} run with prompt ${JSON.stringify(prompt)}`);
  }
  for (const args of ["", "  ", "--debug", " --debug", "--debug "]) {
    assert((await run(args)).error === "Missing pipeline name", `${JSON.stringify(args)}: usage`);
  }
  assert((await run("--debugx hi")).error?.includes("Pipeline file not found: --debugx.json"), "another flag is still a pipeline name");
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
