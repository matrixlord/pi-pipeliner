// Verifies that the debug log has every error of the loop summary model:
// imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePipeline } from "../executor/executor.js";
import { getLogPath, initDebugLogger, resetDebugLogger } from "../debug-logger.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");
const pipelineFile = path.join(process.cwd(), ".pi", "pipelines", "x.json");
fs.mkdirSync(path.dirname(pipelineFile));
const ACCEPT_GOOD = path.join(process.cwd(), "accept-good.sh");
fs.writeFileSync(ACCEPT_GOOD, "grep -q GOOD");

const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => realSetTimeout(fn, ms === 1_000 ? 0 : ms, ...args);

const providerError = (errorMessage: string) => ["message_end", "turn_end"].map((type) => ({ type, message: { role: "assistant", stopReason: "error", errorMessage } }));

async function run(replies: Array<string | Error>, events: any[][] = [], summary: Record<string, any> = {}, isDebug = true) {
  (globalThis as any).__piMock = { replies: ["DONE", ...replies], events: [[], ...events] };
  resetDebugLogger();
  initDebugLogger(pipelineFile);
  const loop: any = { id: "l", type: "loop", max: 1, outputEscapeCondition: { a: "DONE" }, summary, children: [{ id: "a", type: "prompt", path: "hello.md" }] };
  const result: any = await executePipeline([loop], "go", pipelineFile, {
    isDebug,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    ui: { notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {} },
  } as any);
  const log = isDebug || fs.existsSync(getLogPath()!) ? fs.readFileSync(getLogPath()!, "utf8") : "";
  const lines = log.split("\n").filter((line) => line.includes("] Summary model")).map((line) => line.replace(/^\[.*?\] Summary model /, ""));
  return { lines: lines.join("\n"), summary: result.steps[0].summary, failed: !!result.failed };
}

console.log("Debug log of summary model errors");

{
  const { lines, summary, failed } = await run(["", "", ""], [providerError("401: a"), providerError("401: b"), providerError("401: c")]);
  assert(lines === [
    'error for loop "l" iteration 1: 401: a',
    'retry 1/2 for loop "l" iteration 1',
    'error for loop "l" iteration 1: 401: b',
    'retry 2/2 for loop "l" iteration 1',
    'error for loop "l" iteration 1: 401: c',
    'gave no summary for loop "l" iteration 1 after 3 attempts, l:output unchanged',
  ].join("\n"), `provider error on every attempt:\n${lines}`);
  assert(!summary && !failed, "pipeline continues without the summary");
}

{
  const { lines } = await run([new Error("a"), new Error("b"), new Error("c")]);
  assert(lines === [
    'attempt 1/3 failed for loop "l" iteration 1: a',
    'retry 1/2 for loop "l" iteration 1',
    'attempt 2/3 failed for loop "l" iteration 1: b',
    'retry 2/2 for loop "l" iteration 1',
    'attempt 3/3 failed for loop "l" iteration 1: c',
    'gave no summary for loop "l" iteration 1 after 3 attempts, l:output unchanged',
  ].join("\n"), `thrown error on every attempt:\n${lines}`);
}

{
  const { lines, summary } = await run([new Error("a"), "my summary"]);
  assert(lines === [
    'attempt 1/3 failed for loop "l" iteration 1: a',
    'retry 1/2 for loop "l" iteration 1',
    'succeeded on retry 1/2 for loop "l" iteration 1',
  ].join("\n") && summary.includes("my summary"), `summary after an error:\n${lines}`);
}

{
  const { lines, summary } = await run(["bad", "", "GOOD"], [[], providerError("500: busy")], { validator: ACCEPT_GOOD });
  assert(lines === 'error for loop "l" iteration 1: 500: busy' && summary.includes("GOOD"), `error while the validator asks again:\n${lines}`);
}

{
  const { lines, summary } = await run(["my summary"], [[{ type: "message_end", message: { role: "assistant", stopReason: "stop" } }]]);
  assert(lines === "" && summary.includes("my summary"), "nothing logged as an error for a good summary");
}

{
  const { lines } = await run([new Error("a"), "", ""], [[], providerError("401: b")], {}, false);
  assert(lines === "", `nothing logged without debug:\n${lines}`);
}

resetDebugLogger();
console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
