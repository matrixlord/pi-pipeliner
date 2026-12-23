// Verifies that the debug log names the real reason of a failed model attempt:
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

const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => realSetTimeout(fn, ms === 10_000 ? 0 : ms, ...args);

const PROVIDER_ERROR = [{ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "401: bad key" } }];
const TOOL_LOOP = Array(10).fill({ type: "tool_execution_start", toolName: "read", args: { path: "a" } });
const COMPACTION = [{ type: "compaction_start" }, { type: "compaction_end", result: {} }];

async function attemptLines(replies: Array<string | Error>, events: any[][] = []): Promise<string> {
  (globalThis as any).__piMock = { replies, events };
  resetDebugLogger();
  initDebugLogger(pipelineFile);
  await executePipeline([{ id: "a", type: "prompt", path: "hello.md", retry: 1 } as any], "go", pipelineFile, {
    isDebug: true,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    ui: { notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {} },
  } as any);
  const log = fs.readFileSync(getLogPath()!, "utf8");
  return log.split("\n").filter((line) => /attempt \d|retry \d|FAILED:/.test(line)).map((line) => line.replace(/^\[.*?\] /, "")).join("\n");
}

function expect(name: string, actual: string, lines: string[]): void {
  assert(actual === lines.join("\n"), `${name}:\n${actual}`);
}

console.log("Debug log of failed model attempts");

expect("provider error", await attemptLines(["", ""], [PROVIDER_ERROR, PROVIDER_ERROR]), [
  'Prompt "a" attempt 1/2: model error: 401: bad key',
  'Prompt "a" retry 1/1',
  'Prompt "a" attempt 2/2: model error: 401: bad key',
  'Prompt step "a" FAILED: 401: bad key',
]);

expect("thrown error", await attemptLines([new Error("no key"), new Error("no key")]), [
  'Prompt "a" attempt 1/2: model error: no key',
  'Prompt "a" retry 1/1',
  'Prompt "a" attempt 2/2: model error: no key',
  'Prompt step "a" FAILED: no key',
]);

expect("no answer", await attemptLines(["", ""]), [
  'Prompt "a" attempt 1/2: no response from model',
  'Prompt "a" retry 1/1',
  'Prompt "a" attempt 2/2: no response from model',
  'Prompt step "a" FAILED: model returned no response',
]);

expect("repeated tool call", await attemptLines([], [TOOL_LOOP, COMPACTION, TOOL_LOOP]), [
  'Prompt "a" attempt 1/2: tool call loop',
  'Prompt "a" retry 1/1',
  'Prompt "a" attempt 2/2: model error: same tool call 10 times in a row',
  'Prompt step "a" FAILED: same tool call 10 times in a row',
]);

expect("answer after an error", await attemptLines(["", "ok"], [PROVIDER_ERROR]), [
  'Prompt "a" attempt 1/2: model error: 401: bad key',
  'Prompt "a" retry 1/1',
  'Prompt "a" succeeded on retry 1/1',
]);

resetDebugLogger();
console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
