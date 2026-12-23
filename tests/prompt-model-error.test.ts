// Verifies that an error thrown by the model session is retried like an empty
// response, with doubling waits, and fails the step and its loop when every
// attempt fails — imports the real executor.ts with the mocked SDK.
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

// Records the waits between attempts and skips them. MAX_WAIT_MS timers (2 hours)
// and the idle timer (300 ms) keep their real delay.
const realSetTimeout = globalThis.setTimeout;
let waits: number[] = [];
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => {
  if (ms !== undefined && ms >= 10_000 && ms < 3_600_000) {
    waits.push(ms);
    return realSetTimeout(fn, 0, ...args);
  }
  return realSetTimeout(fn, ms, ...args);
};

const ERROR = "No API key found for lmstudio.";

enterProjectWithPrompt("hello.md");

function makeStep(overrides: Record<string, any> = {}) {
  return { id: "p1", type: "prompt" as const, path: "hello.md", ...overrides };
}

function mockReplies(replies: Array<string | Error>) {
  waits = [];
  (globalThis as any).__piMock = { replies };
}

const debugCtx: any = {
  isDebug: false,
  model: { id: "default_model", provider: "lmstudio" },
  modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
};

console.log("session error — retried until the model answers");

{
  mockReplies(["", new Error(ERROR), new Error(ERROR), "done"]);
  const result: any = await executeStep(makeStep(), "/tmp", {}, debugCtx);
  assert(result.output === "done", "output is the answer of the attempt that worked");
  assert(!result.modelFailed, "step is not modelFailed");
  assert(JSON.stringify(waits) === "[10000,20000,40000]", `waits double between attempts (${JSON.stringify(waits)})`);
}

console.log("\nsession error on every attempt — step fails");

{
  mockReplies([1, 2, 3, 4, 5].map(() => new Error(ERROR)));
  const result: any = await executeStep(makeStep(), "/tmp", {}, debugCtx);
  assert(result.modelFailed === true, "step is modelFailed");
  assert(result.output === `(model error: ${ERROR})`, "output carries the error message");
  assert((globalThis as any).__piMock.replies.length === 1, "default retry: 4 attempts made");
}

{
  mockReplies([1, 2, 3].map(() => new Error(ERROR)));
  const result: any = await executeStep(makeStep({ retry: 1 }), "/tmp", {}, debugCtx);
  assert(result.modelFailed === true && (globalThis as any).__piMock.replies.length === 1, "retry: 1 makes 2 attempts");
}

console.log("\nsession error on every attempt inside a loop — loop stops in that iteration");

{
  mockReplies([1, 2, 3, 4, 5, 6].map(() => new Error(ERROR)));
  const loop: any = {
    id: "loop1",
    type: "loop",
    max: 3,
    outputEscapeCondition: { p1: "{{APPROVED}}" },
    children: [makeStep({ retry: 1 })],
  };
  const variables: any = {};
  const result: any = await executeStep(loop, "/tmp", variables, debugCtx);
  assert(result.failed === true && result.stoppedBecause === "child_step_failed", "loop fails with child_step_failed");
  assert(result.iterations === 1, "no further iteration runs");
  assert(!("loop1:p1:output" in variables), "the error is not stored as the step's output");
}

delete (globalThis as any).__piMock;

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case that reaches the mock session leaves a MAX_WAIT_MS timer running in
// prompt.ts's Promise.race — exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
