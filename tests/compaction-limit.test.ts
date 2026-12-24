// Verifies that a prompt step whose context is compacted again and again
// without an answer ends: imports the real prompt.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the mock hooks).

import { executePrompt } from "../executor/prompt.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) =>
  realSetTimeout(fn, ms !== undefined && ms >= 10_000 && ms < 3_600_000 ? 0 : ms === 300 ? 1 : ms, ...args);

enterProjectWithPrompt("hello.md");

const usage: any = { record: () => {}, incomplete: () => {} };
const thinking = (stopReason: string) => ({ type: "message_end", message: { role: "assistant", stopReason, usage: { input: 1, output: 5 } } });
const compacted = (stopReason = "stop") => [thinking(stopReason), { type: "compaction_start" }, { type: "compaction_end", result: {}, willRetry: false }];
const answer = [{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "done" } }, thinking("stop")];

async function run(rounds: any[][], retry: number) {
  const mock: any = { replies: [], events: [...rounds] };
  (globalThis as any).__piMock = mock;
  const step: any = { id: "p1", type: "prompt", path: "hello.md", retry };
  const result = await executePrompt(step, "/tmp", {}, { isDebug: false }, { id: "m", provider: "lmstudio" } as any, usage);
  delete (globalThis as any).__piMock;
  return { result, sent: rounds.length - mock.events.length, disposed: mock.disposed };
}

for (const stopReason of ["stop", "length"]) {
  const { result, sent, disposed } = await run(Array(60).fill(compacted(stopReason)), 1);
  assert(result.modelFailed === true && sent === 22 && disposed === 1, `compaction after every answer (${stopReason}): 2 attempts of 11 prompts, step fails (${sent})`);
}

{
  const { result, sent } = await run([...Array(11).fill(compacted()), answer], 1);
  assert(result.output === "done" && sent === 12, "next attempt can give the answer");
}

{
  const { result, sent } = await run([...Array(10).fill(compacted()), answer], 0);
  assert(result.output === "done" && sent === 11, "answer after 10 compactions is used");
}

{
  const { result, sent } = await run([...Array(10).fill(compacted()), [thinking("stop")], answer], 0);
  assert(result.output === "done" && sent === 12, "thinking only without another compaction is continued as before");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
