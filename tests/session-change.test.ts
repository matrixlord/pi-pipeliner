// Tests for a session change during a pipeline: pi makes the command ctx throw after /new, /resume, /fork and /reload.
// The pipeline must finish and show its report.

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-session-change-"));
fs.mkdirSync(path.join(dir, ".pi", "pipelines"), { recursive: true });
fs.mkdirSync(path.join(dir, ".pi", "extensions", "pipeliner-session"), { recursive: true });
fs.writeFileSync(path.join(dir, ".pi", "extensions", "pipeliner-session", "index.mjs"), `export const executor = {
  type: "session",
  async execute(step) {
    if (step.change) globalThis.__changeSession();
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (step.fails) return { stepId: step.id, failed: true, failReason: "step broke", timestamp: Date.now() };
    return { stepId: step.id, output: step.id, timestamp: Date.now() };
  },
};
`);
let handler: any;
extension({ on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
const cwd = process.cwd();
process.chdir(dir);

let uncaught: string[] = [];
process.on("uncaughtException", (err) => uncaught.push(err.message));

async function run(steps: any[]) {
  fs.writeFileSync(path.join(dir, ".pi", "pipelines", "change.json"), JSON.stringify(steps));
  uncaught = [];
  let stale = false;
  let updatesAfterChange = 0;
  const widgets: Array<string[] | undefined> = [];
  const notes: Array<{ text: string; type?: string }> = [];
  const ui = {
    notify(text: string, type?: string) { notes.push({ text, type }); },
    setWorkingMessage() {},
    setWorkingVisible() {},
    setWidget(_key: string, lines: string[] | undefined) { widgets.push(lines); if (stale && lines) updatesAfterChange++; },
  };
  const active = <T>(value: T): T => { if (stale) throw new Error("This extension ctx is stale"); return value; };
  const ctx = {
    get ui() { return active(ui); },
    get model() { return active(undefined); },
    get modelRegistry() { return active(undefined); },
    get cwd() { return active(dir); },
    isIdle: () => active(true),
    isProjectTrusted: () => active(true),
  };
  (globalThis as any).__changeSession = () => { stale = true; };
  let result: any;
  let error: string | undefined;
  try { result = await handler("change", ctx); } catch (err) { error = (err as Error).message; }
  return { result, error, stale, updatesAfterChange, widgets, report: notes[notes.length - 1] };
}

try {
  console.log("Pipeline finishes after a session change");
  {
    const { result, error, stale, updatesAfterChange, widgets, report } = await run([{ id: "one", type: "session", change: true }, { id: "two", type: "session" }]);
    assert(stale, "session changed during the first step");
    assert(uncaught.length === 0, `no uncaught exception: ${JSON.stringify([...new Set(uncaught)])}`);
    assert(error === undefined && result?.success === true, `command succeeds: ${error ?? "no error"}`);
    assert(updatesAfterChange > 1, `spinner line still updated: ${updatesAfterChange} updates`);
    assert(widgets[widgets.length - 1] === undefined, "spinner line cleared");
    assert(report?.type === "info" && report.text.startsWith("=== Pipeline Execution Report ===") && report.text.includes("two"), "report shown with the step that ran after the change");
  }

  console.log("Pipeline that fails after a session change shows its failure");
  {
    const { result, error, widgets, report } = await run([{ id: "one", type: "session", change: true, fails: true }]);
    assert(uncaught.length === 0, `no uncaught exception: ${JSON.stringify([...new Set(uncaught)])}`);
    assert(error === undefined && result?.success === false, `command ends without an exception: ${error ?? "no error"}`);
    assert(report?.type === "error" && report.text.includes("step broke"), "report shown as an error with the reason");
    assert(widgets[widgets.length - 1] === undefined, "spinner line cleared");
  }
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
