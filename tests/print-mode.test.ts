// Verifies what /pipe does without a UI (pi -p and --mode json): messages and
// the report go to stderr and a failure sets the exit code. With a UI, and in
// the session of a prompt step, nothing is printed.
//
// Run via run-tests.sh (requires the mock hooks).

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-print-mode-"));
fs.mkdirSync(path.join(dir, ".pi", "pipelines"), { recursive: true });
fs.mkdirSync(path.join(dir, ".pi", "extensions", "pipeliner-probe"), { recursive: true });
fs.writeFileSync(path.join(dir, ".pi", "extensions", "pipeliner-probe", "index.mjs"), `export const executor = {
  type: "probe",
  async execute(step, ctx) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (step.id === "throws") throw new Error("probe broke");
    const failReason = "hasUI=" + ctx.debugCtx.hasUI;
    return { stepId: step.id, output: "", timestamp: Date.now(), ...(step.id === "fails" ? { failed: true, failReason } : {}) };
  },
};
`);
for (const id of ["works", "fails", "throws"]) {
  fs.writeFileSync(path.join(dir, ".pi", "pipelines", `${id}.json`), JSON.stringify([{ id, type: "probe" }]));
}
const cwd = process.cwd();
process.chdir(dir);

async function run(name: string, { hasUI = false, started = true } = {}) {
  let handler: any;
  extension({
    on: (event: string, listener: any) => { if (event === "session_start" && started) listener({}, { cwd: dir }); },
    registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; },
  } as any);
  const notes: string[] = [];
  const ui = { notify: (text: string) => { notes.push(text); }, setWorkingMessage() {}, setWidget() {} };
  const printed: string[] = [];
  const { error: realError, log: realLog } = console;
  let stdout = 0;
  console.error = (text: string) => { printed.push(text); };
  console.log = () => { stdout++; };
  process.exitCode = undefined;
  let thrown: string | undefined;
  try {
    await handler(name, { ui, hasUI, cwd: dir, isProjectTrusted: () => true });
  } catch (err) {
    thrown = (err as Error).message;
  } finally {
    Object.assign(console, { error: realError, log: realLog });
  }
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  return { notes, printed, stdout, exitCode, thrown };
}

const REPORT = "=== Pipeline Execution Report ===";

try {
  console.log("No UI: messages on stderr, exit code");
  {
    const { printed, stdout, exitCode } = await run("works");
    assert(printed.length === 1 && printed[0].startsWith(REPORT) && stdout === 0 && exitCode === undefined, `success: only the report, no exit code: ${JSON.stringify(printed)}`);
  }
  {
    const { printed, exitCode } = await run("fails");
    assert(printed.some((text) => text.startsWith(REPORT) && text.includes("hasUI=false")) && exitCode === 1, `failure: report and exit code 1, the step sees no UI: ${JSON.stringify(printed)}`);
  }
  {
    const { printed, exitCode } = await run("missing");
    assert(printed.length === 1 && printed[0].includes("missing.json") && exitCode === 1, `missing pipeline: message and exit code 1: ${JSON.stringify(printed)}`);
  }
  {
    const { thrown, exitCode } = await run("throws");
    assert(thrown === "probe broke" && exitCode === 1, "step that throws: error passed on to pi and exit code 1");
  }

  console.log("\nUI: unchanged");
  {
    const { notes, printed, exitCode } = await run("fails", { hasUI: true });
    assert(printed.length === 0 && exitCode === undefined, "nothing on stderr, no exit code");
    assert(notes.some((text) => text.startsWith("Step ")) && notes.some((text) => text.startsWith(REPORT) && text.includes("hasUI=true")), `running steps and report shown: ${JSON.stringify(notes)}`);
  }

  console.log("\nSession of a prompt step");
  {
    const { printed, exitCode } = await run("fails", { started: false });
    assert(printed.length === 0 && exitCode === undefined, "nothing on stderr, no exit code");
  }
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
