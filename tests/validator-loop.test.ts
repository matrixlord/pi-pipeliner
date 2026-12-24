// Verifies that a prompt step whose validator rejects every answer stops the
// loops around it and the pipeline: imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePipeline } from "../executor/executor.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");

function script(name: string, content: string): string {
  const file = path.join(process.cwd(), name);
  fs.writeFileSync(file, content);
  return file;
}

const REJECT = script("reject.sh", "echo wrong; exit 1");
const KILLED = script("killed.sh", "echo wrong; kill -9 $$");
const ACCEPT_DONE = script("accept-done.sh", 'grep -q DONE || { echo "say DONE"; exit 1; }');
const QUIET = script("quiet.sh", "grep -q DONE");

const check = (overrides: Record<string, any> = {}): any => ({ id: "check", type: "prompt", path: "hello.md", validator: REJECT, ...overrides });
const work = (children: any[], overrides: Record<string, any> = {}): any => ({ id: "work", type: "loop", max: 3, outputEscapeCondition: { check: "DONE" }, children, ...overrides });
const after: any = { id: "after", type: "prompt", path: "hello.md" };

async function run(pipeline: any[], replies: string[]) {
  const mock: any = { replies: [...replies] };
  (globalThis as any).__piMock = mock;
  const notifications: string[] = [];
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    ui: { notify: (message: string) => notifications.push(message), setStatus: () => {}, setWorkingMessage: () => {} },
  };
  const result: any = await executePipeline(pipeline, "go", path.join(process.cwd(), "x.json"), debugCtx);
  delete (globalThis as any).__piMock;
  return { result, notifications, repliesLeft: mock.replies.length, prompts: mock.prompts };
}

const REASON = 'Child step "check" in loop "work" (iteration 1) failed output validation';
const DONE_30 = Array(30).fill("DONE");

console.log("rejected step in a loop: loop and pipeline stop");

{
  const { result, notifications, repliesLeft } = await run([work([check()], { summary: {} }), after], DONE_30);
  assert(result.failed === true && result.failReason === REASON, `pipeline fails with the validation reason (${result.failReason})`);
  assert(result.steps[0].stoppedBecause === "child_step_failed", "exit text in the rejected answer does not end the loop as passed");
  assert(result.steps[0].iterations === 1 && repliesLeft === 20, "10 answers requested, no further round, summary or step");
  assert(notifications.includes(`Loop "work" stopped: ${REASON}`), "notification names the validation, not a missing response");
}

console.log("\nvalidator killed by a signal: answer rejected");

{
  const { result, repliesLeft } = await run([check({ validator: KILLED }), after], DONE_30);
  assert(result.failed === true && result.failReason === 'Step "check" output validation failed after 10 attempts', `pipeline fails with the validation reason (${result.failReason})`);
  assert(repliesLeft === 20, "10 answers requested, next step not run");
}

console.log("\nrejected async step in a loop: loop and pipeline stop");

{
  const { result } = await run([work([check({ async: true })]), after], DONE_30);
  assert(result.failed === true && result.failReason === REASON, "pipeline fails with the validation reason");
}

console.log("\nrejected step in a nested loop: every loop stops");

{
  const { result } = await run([
    { id: "outer", type: "loop", max: 3, outputEscapeCondition: { check: "DONE" }, children: [work([check()])] } as any,
    after,
  ], DONE_30);
  assert(result.failed === true && result.failReason === REASON, "pipeline fails with the reason of the inner step");
  assert(result.steps[0].stoppedBecause === "child_step_failed" && result.steps[0].iterations === 1, "outer loop stops in the same round");
}

console.log("\nanswer accepted after a rejection: loop continues");

{
  const { result } = await run([work([check({ validator: ACCEPT_DONE })]), after], ["no", "DONE", "end"]);
  assert(!result.failed && result.steps[0].stoppedBecause === "output_escape_condition_met", "loop ends on its exit text");
  assert(result.steps[1].output === "end", "next step runs");
}

console.log("\nempty answer after a rejection: never accepted, asked again");

{
  const RUNS = path.join(process.cwd(), "runs.txt");
  const NO_BAD = script("no-bad.sh", `echo run >> '${RUNS}'; if grep -q BAD; then echo "remove BAD"; exit 1; fi`);
  const runs = () => fs.readFileSync(RUNS, "utf8").trim().split("\n").length;

  const accepted = await run([check({ validator: NO_BAD }), after], ["BAD", "", "", "good", "end"]);
  assert(!accepted.result.failed && accepted.result.steps[0].output === "good", `next answer with text is the output (${JSON.stringify(accepted.result.steps[0].output)})`);
  assert(runs() === 2, `script not run on an empty answer (${runs()} runs)`);

  const { result, repliesLeft, prompts } = await run([check({ validator: NO_BAD }), after], ["BAD", ...Array(9).fill(""), "good"]);
  assert(result.failed === true && result.failReason === 'Step "check" output validation failed after 10 attempts', `only empty answers: pipeline fails (${result.failReason})`);
  assert(repliesLeft === 1 && prompts.length === 10 && prompts.slice(1).every((p: string) => p === "remove BAD"), "empty answers count toward the 10, the rejection is sent again");
}

console.log("\nvalidator that prints nothing: the model is told about the rejection");

{
  const { result, prompts } = await run([check({ validator: QUIET })], ["no", "DONE"]);
  assert(!result.failed && result.steps[0].output === "DONE", "second answer accepted");
  assert(prompts.length === 2 && prompts[1].includes("rejected"), `rejection sent as the next message (${JSON.stringify(prompts[1])})`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
