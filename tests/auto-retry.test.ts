// Verifies that every prompt step and loop summary session has pi's auto-retry
// turned off before its first prompt, without a call that saves pi's settings:
// imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import { executeStep } from "../executor/executor.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) =>
  realSetTimeout(fn, ms !== undefined && ms >= 1_000 && ms < 3_600_000 ? 0 : ms, ...args);

enterProjectWithPrompt("hello.md");

const OFF = '[{"retry":{"enabled":false}}]';
const debugCtx: any = {
  isDebug: false,
  model: { id: "default_model", provider: "lmstudio" },
  modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
};

async function run(step: any, replies: Array<string | Error>) {
  const atPrompt: string[] = [];
  const mock: any = { replies, handled: () => { atPrompt.push(JSON.stringify(mock.overrides)); return false; } };
  (globalThis as any).__piMock = mock;
  const result: any = await executeStep(step, "/tmp", {}, debugCtx);
  return { result, atPrompt };
}

console.log("prompt step");

{
  const { result, atPrompt } = await run({ id: "p", type: "prompt", path: "hello.md" }, [new Error("503"), "", "done"]);
  assert(result.output === "done", `step answers on its third attempt (${result.output})`);
  assert(atPrompt.length === 3 && atPrompt.every((o) => o === OFF), `auto-retry is off in the session of each attempt (${atPrompt})`);
}

console.log("\nloop summary");

{
  const loop = { id: "l", type: "loop", max: 1, outputEscapeCondition: { a: "DONE" }, summary: {}, children: [{ id: "a", type: "prompt", path: "hello.md" }] };
  const { result, atPrompt } = await run(loop, ["DONE", "", new Error("503"), "the summary"]);
  assert(result.summary?.endsWith("the summary"), `summary is written on its third attempt (${result.summary})`);
  assert(atPrompt.length === 4 && atPrompt.every((o) => o === OFF), `auto-retry is off in the session of each summary attempt (${atPrompt})`);
}

delete (globalThis as any).__piMock;

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
