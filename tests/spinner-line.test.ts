// Tests for the spinner line: "Running pipeline: <name>" after the spinner frame while the pipeline runs.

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

console.log("Spinner line shows the pipeline name while steps run");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-spinner-"));
  fs.mkdirSync(path.join(dir, ".pi", "pipelines"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".pi", "extensions", "pipeliner-pause"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".pi", "extensions", "pipeliner-pause", "index.mjs"), `export const executor = {
  type: "pause",
  async execute(step) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { stepId: step.id, output: "", timestamp: Date.now() };
  },
};
`);
  fs.writeFileSync(path.join(dir, ".pi", "pipelines", "spin_test.json"), JSON.stringify([{ id: "pause", type: "pause" }]));
  let handler: any;
  extension({ on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
  const widgets: Array<string[] | undefined> = [];
  const messages: Array<string | undefined> = [];
  const ctx = {
    ui: { notify() {}, setWorkingMessage(message?: string) { messages.push(message); }, setWorkingVisible() {}, setWidget(_key: string, lines: string[] | undefined) { widgets.push(lines); } },
    isIdle: () => true,
    cwd: dir,
    isProjectTrusted: () => true,
  };
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    await handler("spin_test", ctx);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const lines = widgets.filter((w): w is string[] => w !== undefined);
  assert(lines.length > 1, `widget updated while running: ${lines.length} updates`);
  assert(lines.every(w => w.length === 1 && /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] {2}Running pipeline: spin_test$/.test(w[0])), `every line is a spinner frame and the pipeline name: ${JSON.stringify(lines[lines.length - 1])}`);
  assert(new Set(lines.map(w => w[0][0])).size > 1, "spinner frame animates");
  assert(widgets[widgets.length - 1] === undefined, "widget cleared after the pipeline ends");
  assert(messages.length > 1 && messages[messages.length - 1] === undefined, "working message cleared after the pipeline ends");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
