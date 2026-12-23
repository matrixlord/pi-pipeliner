// Verifies that a prompt step's "effort" field reaches createAgentSession as
// thinkingLevel, and is absent when the step has no effort — imports the real
// executor.ts with the mocked SDK so it catches real wiring bugs.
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

enterProjectWithPrompt("hello.md");

function makeStep(overrides: Record<string, any> = {}) {
  return { id: "p1", type: "prompt" as const, path: "hello.md", ...overrides };
}

const debugCtx: any = {
  isDebug: false,
  model: { id: "default_model", provider: "lmstudio" },
  modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
};

console.log("prompt step effort — reaches the session as thinkingLevel");

{
  (globalThis as any).__piMock = { replies: ["done"] };
  const result: any = await executeStep(makeStep({ effort: "high" }), "/tmp", {}, debugCtx);
  assert(result.output === "done", "step succeeds with the mocked reply");
  assert((globalThis as any).__piMock.options.thinkingLevel === "high", "effort \"high\" passed to createAgentSession as thinkingLevel");
}

console.log("\nprompt step without effort — no thinkingLevel in session options");

{
  (globalThis as any).__piMock = { replies: ["done"] };
  await executeStep(makeStep(), "/tmp", {}, debugCtx);
  assert(!("thinkingLevel" in (globalThis as any).__piMock.options), "no thinkingLevel when the step has no effort field");
}

delete (globalThis as any).__piMock;

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case that reaches the mock session leaves a MAX_WAIT_MS timer running in
// prompt.ts's Promise.race — exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);