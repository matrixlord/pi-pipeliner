// Verifies that the text of an answer that ended with an error is never kept, as
// the output of a prompt step or as a loop summary: imports the real prompt.ts
// and prompt-summary.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePrompt } from "../executor/prompt.js";
import { summarizeWithPrompt } from "../executor/builtin/prompt-summary.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const waits: number[] = [];
const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => {
  const isRetryWait = ms !== undefined && ms >= 10_000 && ms < 3_600_000;
  if (isRetryWait) waits.push(ms);
  return realSetTimeout(fn, isRetryWait ? 0 : ms, ...args);
};

enterProjectWithPrompt("hello.md");

const VALIDATOR = path.join(process.cwd(), "check.sh");
fs.writeFileSync(VALIDATOR, 'if grep -q BAD; then echo "try again"; exit 1; fi');

const usage: any = { record: () => {}, incomplete: () => {} };

const message = (stopReason: string, text: string) => [
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } },
  { type: "message_end", message: { role: "assistant", stopReason, ...(stopReason === "error" ? { errorMessage: "terminated" } : {}) } },
];
const cut = (text = "PARTIAL ") => message("error", text);
const answer = (text = "COMPLETE") => message("stop", text);
const compaction = (willRetry: boolean) => [{ type: "compaction_start" }, { type: "compaction_end", result: {}, willRetry }];
const TOOL_CALL = { type: "tool_execution_start", toolName: "read", args: { path: "a" } };

async function run(rounds: any[][], overrides: Record<string, any> = {}) {
  const mock: any = { replies: [], events: [...rounds] };
  (globalThis as any).__piMock = mock;
  waits.length = 0;
  const step: any = { id: "p1", type: "prompt", path: "hello.md", retry: 1, ...overrides };
  const result = await executePrompt(step, "/tmp", {}, { isDebug: false }, { id: "m", provider: "lmstudio" } as any, usage);
  delete (globalThis as any).__piMock;
  return { result, retries: waits.length, roundsLeft: mock.events.length, disposed: mock.disposed };
}

console.log("prompt step");

{
  const { result, retries } = await run([cut(), answer()]);
  assert(result.output === "COMPLETE" && !result.modelFailed && retries === 1, "cut answer: next attempt gives the output");
}

{
  const { result, roundsLeft } = await run([cut(), cut(), answer()]);
  assert(result.modelFailed === true && result.modelError === "terminated" && roundsLeft === 1, "cut on every attempt: step fails with the model error");
}

{
  const { result, retries } = await run([[...cut(), ...answer()]]);
  assert(result.output === "COMPLETE" && retries === 0, "pi asks again after an error: only the new answer");
}

{
  const { result, retries } = await run([[...message("length", "PARTIAL "), ...compaction(true), ...answer()]]);
  assert(result.output === "COMPLETE" && retries === 0, "pi asks again after a compaction: only the new answer");
}

{
  const { result, retries } = await run([[...answer(), ...compaction(false)]]);
  assert(result.output === "COMPLETE" && retries === 0, "compaction after a complete answer keeps it");
}

{
  const { result, retries } = await run([message("length", "LONG")]);
  assert(result.output === "LONG" && retries === 0, "answer that reached the length limit is kept");
}

{
  const { result, retries } = await run([[...cut(), TOOL_CALL, ...answer()]]);
  assert(result.output === "COMPLETE" && retries === 0, "text before a tool call is not kept");
}

console.log("\nprompt step with a validator");

{
  const { result, retries, disposed } = await run([answer("BAD"), cut(), answer()], { validator: VALIDATOR });
  assert(result.output === "COMPLETE" && retries === 1 && disposed === 1, "cut corrected answer: next attempt gives the output");
}

{
  const { result, retries } = await run([answer("BAD"), cut(""), answer()], { validator: VALIDATOR });
  assert(result.output === "COMPLETE" && retries === 1, "error without text is not sent to the validator");
}

{
  const { result, roundsLeft, disposed } = await run([answer("BAD"), cut(), answer()], { validator: VALIDATOR, retry: 0 });
  assert(result.modelFailed === true && !result.validatorFailed && result.modelError === "terminated" && roundsLeft === 1 && disposed === 1, "no attempt left: step fails with the model error");
}

{
  const { result, retries } = await run([answer("BAD"), [...cut(), ...answer()]], { validator: VALIDATOR });
  assert(result.output === "COMPLETE" && retries === 0, "pi asks again after an error: only the new answer is checked");
}

{
  const { result, retries } = await run([answer("BAD"), answer()], { validator: VALIDATOR });
  assert(result.output === "COMPLETE" && retries === 0, "corrected answer passes in the same attempt");
}

console.log("\nloop summary");

async function summarize(rounds: any[][]) {
  (globalThis as any).__piMock = { replies: [], events: [...rounds] };
  const session = await summarizeWithPrompt("P", {}, { debugCtx: { model: "m" }, isDebug: false, loopId: "l", iteration: 1, helpers: {}, usage } as any);
  const reply = rounds.length > 1 ? await session.reply("fix it") : undefined;
  session.dispose();
  delete (globalThis as any).__piMock;
  return { output: session.output, reply };
}

assert((await summarize([cut()])).output === "", "cut summary is empty, so the loop tries again");
assert((await summarize([[...cut(), ...answer()]])).output === "COMPLETE", "pi asks again after an error: only the new summary");
assert((await summarize([[...message("length", "PARTIAL "), ...compaction(true), ...answer()]])).output === "COMPLETE", "pi asks again after a compaction: only the new summary");
assert((await summarize([[...answer(), ...compaction(false)]])).output === "COMPLETE", "compaction after a complete summary keeps it");
assert((await summarize([answer("BAD"), cut()])).reply === "", "cut corrected summary is empty");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
