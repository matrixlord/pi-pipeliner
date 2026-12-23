// Verifies which tools option a prompt step passes to createAgentSession, also
// inside a loop: imports the real executor.ts with the mocked SDK.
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

const debugCtx: any = {
  isDebug: false,
  model: { id: "default_model", provider: "lmstudio" },
  modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
};

async function sessionOptions(step: Record<string, any>): Promise<any> {
  const mock: any = { replies: ["done"] };
  (globalThis as any).__piMock = mock;
  await executeStep(step as any, "/tmp", {}, debugCtx);
  delete (globalThis as any).__piMock;
  return mock.options;
}

const prompt = (overrides: Record<string, any> = {}) => ({ id: "p1", type: "prompt", path: "hello.md", ...overrides });

console.log("prompt step tools: the list reaches the session");

{
  const options = await sessionOptions(prompt({ tools: ["read", "grep"] }));
  assert(JSON.stringify(options.tools) === '["read","grep"]', "listed tools passed to createAgentSession");
}

console.log("\nprompt step with an empty tools list: the session gets no tools");

{
  const options = await sessionOptions(prompt({ tools: [] }));
  assert(Array.isArray(options.tools) && options.tools.length === 0, "empty list passed to createAgentSession");
}

{
  const options = await sessionOptions({
    id: "l", type: "loop", max: 1, outputEscapeCondition: { p1: "done" }, children: [prompt({ tools: [] })],
  });
  assert(Array.isArray(options.tools) && options.tools.length === 0, "empty list passed for a step in a loop");
}

console.log("\nprompt step without tools: pi's defaults apply");

{
  const options = await sessionOptions(prompt());
  assert(!("tools" in options), "no tools option when the step has no tools field");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
