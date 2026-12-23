// Verifies that 10 identical tool calls in a row stop the attempt and count as
// failed, also after a compaction or after the validator rejected an answer, and
// that a rejected answer starts the count again: imports the real prompt.ts with
// the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePrompt } from "../executor/prompt.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// Skips the waits between attempts. The 2-hour limit and the idle timer keep
// their real delay.
const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) =>
  realSetTimeout(fn, ms !== undefined && ms >= 10_000 && ms < 3_600_000 ? 0 : ms, ...args);

enterProjectWithPrompt("hello.md");

const VALIDATOR = path.join(process.cwd(), "check.sh");
fs.writeFileSync(VALIDATOR, 'grep -q done || { echo "say done"; exit 1; }');

const debugCtx: any = { isDebug: false };
const model: any = { id: "m", provider: "lmstudio" };
const usage: any = { record: () => {}, incomplete: () => {} };

const calls = (count: number, file = "a") =>
  Array(count).fill({ type: "tool_execution_start", toolName: "read", args: { path: file } });
const answer = (text: string) => ({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });

const compaction = [{ type: "compaction_start" }, { type: "compaction_end", result: {} }];

async function run(rounds: any[][], overrides: Record<string, any> = {}) {
  const mock: any = { replies: [], events: [...rounds] };
  (globalThis as any).__piMock = mock;
  const step: any = { id: "p1", type: "prompt", path: "hello.md", retry: 0, validator: VALIDATOR, ...overrides };
  const result = await executePrompt(step, "/tmp", {}, debugCtx, model, usage);
  delete (globalThis as any).__piMock;
  return { result, aborted: mock.aborted, disposed: mock.disposed, prompts: mock.prompts.length, roundsLeft: mock.events.length };
}

console.log("loop before the first answer");

{
  const { result, aborted, roundsLeft } = await run([calls(10), [answer("done")]]);
  assert(result.modelFailed === true && aborted === 1 && roundsLeft === 1, "attempt stopped and failed");
}

console.log("\nloop after a compaction");

for (const [name, round] of [["before", [...compaction, ...calls(10)]], ["after", [...calls(10), ...compaction]]] as Array<[string, any[]]>) {
  const { result, aborted, disposed, roundsLeft } = await run([compaction, round, [answer("done")]]);
  assert(result.modelFailed === true && aborted === 1 && disposed === 1 && roundsLeft === 1, `second compaction ${name} the loop: attempt stopped and failed`);
}

{
  const { result, aborted, prompts } = await run([compaction, [...compaction, ...calls(10)], [answer("done")]], { retry: 1 });
  assert(result.output === "done" && aborted === 1 && prompts === 1, "next attempt starts a new session and can pass");
}

console.log("\nloop after a rejected answer");

{
  const { result, aborted, disposed, roundsLeft } = await run([[answer("bad")], calls(10), [answer("done")]]);
  assert(result.modelFailed === true && !result.validatorFailed, "step fails as a model failure, not as a rejected answer");
  assert(aborted === 1 && disposed === 1 && roundsLeft === 1, "session stopped and closed, no further round");
}

{
  const { result, aborted, roundsLeft } = await run([[answer("bad")], calls(10), [answer("bad")], calls(10), [answer("done")]], { retry: 1 });
  assert(result.modelFailed === true && aborted === 2 && roundsLeft === 1, "every attempt is stopped");
}

{
  const { result, aborted, prompts } = await run([[answer("bad")], calls(10), [answer("done")]], { retry: 1 });
  assert(result.output === "done" && aborted === 1 && prompts === 1, "next attempt starts a new session and can pass");
}

console.log("\nno loop");

{
  const { result, aborted, prompts } = await run([[...calls(4), ...compaction], [...calls(5), ...compaction], [answer("done")]]);
  assert(result.output === "done" && aborted === 0 && prompts === 3, "9 calls around two compactions pass");
}

{
  const round = (text: string) => [...calls(1), answer(text)];
  const { result, aborted } = await run([...Array(9).fill(round("bad")), round("done")]);
  assert(result.output === "done" && !result.modelFailed && aborted === 0, "same call once before each of 10 answers passes");
}

{
  const { result, aborted } = await run([[...calls(9), answer("bad")], [...calls(9), answer("done")]]);
  assert(result.output === "done" && aborted === 0, "9 calls before and 9 after a rejection pass");
}

{
  const { result, aborted } = await run([[answer("bad")], [...calls(9), ...calls(1, "b"), ...calls(9), answer("done")]]);
  assert(result.output === "done" && aborted === 0, "a different call in between starts the count again");
}

{
  const { result } = await run(Array(10).fill([answer("bad")]));
  assert(result.validatorFailed === true && !result.modelFailed, "10 rejected answers still fail the validation");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
