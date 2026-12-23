// Tests that /pipe never leaves pi's Working indicator hidden: pi keeps the setting for all later chat turns.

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

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-working-")));
const pipelines = path.join(dir, ".pi", "pipelines");
const plugin = path.join(dir, ".pi", "extensions", "pipeliner-ok");
fs.mkdirSync(pipelines, { recursive: true });
fs.mkdirSync(plugin, { recursive: true });
fs.writeFileSync(path.join(plugin, "index.mjs"), `export const executor = { type: "ok", execute: async (step) => ({ stepId: step.id, output: "", failed: step.fails, timestamp: 0 }) };\n`);
fs.mkdirSync(path.join(pipelines, "unreadable.json"));
fs.writeFileSync(path.join(pipelines, "badjson.json"), "{bad");
fs.writeFileSync(path.join(pipelines, "invalid.json"), JSON.stringify([{ id: "a", type: "prompt", path: "nofile.md" }]));
fs.writeFileSync(path.join(pipelines, "good.json"), JSON.stringify([{ id: "a", type: "ok" }]));
fs.writeFileSync(path.join(pipelines, "failing.json"), JSON.stringify([{ id: "a", type: "ok", fails: true }]));

let handler: any;
extension({ on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
const cwd = process.cwd();
process.chdir(dir);

async function run(args: string, trusted = true) {
  let workingVisible = true;
  const errors: string[] = [];
  const ui = {
    notify(text: string, type?: string) { if (type === "error") errors.push(text); },
    setWorkingMessage() {},
    setWorkingVisible(visible: boolean) { workingVisible = visible; },
    setWidget() {},
  };
  const result = await handler(args, { ui, cwd: dir, isIdle: () => true, isProjectTrusted: () => trusted });
  return { success: result.success, workingVisible, errors: errors.join("\n") };
}

console.log("The Working indicator stays visible after /pipe");
try {
  const cases: Array<[string, string, string, boolean?]> = [
    ["no pipeline name", "", "Usage: /pipe"],
    ["untrusted project", "good", "trusted projects", false],
    ["mistyped name", "missing", "Pipeline file not found: missing.json"],
    ["mistyped name with --debug", "--debug missing", "Pipeline file not found: missing.json"],
    ["unreadable file", "unreadable", "Failed to read pipeline file"],
    ["invalid JSON", "badjson", "Parse failed"],
    ["invalid pipeline", "invalid", "Pipeline validation failed"],
    ["failed pipeline", "failing", "Pipeline Execution Report"],
  ];
  for (const [name, args, error, trusted] of cases) {
    const result = await run(args, trusted);
    assert(result.success === false && result.errors.includes(error), `${name}: the error is shown`);
    assert(result.workingVisible, `${name}: the indicator stays visible`);
  }
  const good = await run("good");
  assert(good.success && good.workingVisible, "successful pipeline: the indicator stays visible");
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
