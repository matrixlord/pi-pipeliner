// Verifies that the report warns about answers and loop summaries that reached
// the output limit of the model, and that the warning never gets into an
// output: imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePipeline } from "../executor/executor.js";
import { generateReport } from "../reporter/report.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");

const VALIDATOR = path.join(process.cwd(), "check.sh");
fs.writeFileSync(VALIDATOR, 'if grep -q BAD; then echo "try again"; exit 1; fi');

const message = (stopReason: string, text: string) => [
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } },
  { type: "message_end", message: { role: "assistant", stopReason } },
];
const cut = (text: string) => message("length", text);
const answer = (text: string) => message("stop", text);

const prompt = (id: string, overrides: Record<string, any> = {}): any => ({ id, type: "prompt", path: "hello.md", ...overrides });
const loop = (overrides: Record<string, any> = {}): any => ({ id: "l", type: "loop", max: 2, outputEscapeCondition: { a: "DONE" }, children: [prompt("a")], ...overrides });

async function run(pipeline: any[], rounds: any[][]) {
  const prompts: string[] = [];
  const mock: any = { replies: [], events: [...rounds], handled: (text: string) => { prompts.push(text); return false; } };
  (globalThis as any).__piMock = mock;
  const result: any = await executePipeline(pipeline, "go", path.join(process.cwd(), "x.json"), {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    ui: { notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {} },
  });
  delete (globalThis as any).__piMock;
  const warnings = generateReport(result).split("\n").filter((line) => line.includes("cut off")).map((line) => line.trim());
  return { result, warnings: warnings.join("|"), prompts };
}

const LIMIT = "was cut off by the model's output limit";

console.log("prompt step");

{
  const { result, warnings, prompts } = await run([prompt("a"), prompt("b", { append: "{a:output}" })], [cut("HALF"), answer("end")]);
  assert(warnings === `- a: the answer ${LIMIT}`, `cut off answer: warning (${warnings})`);
  assert(!result.failed && result.steps[0].output === "HALF" && prompts[1] === '<input source="a:output">\nHALF\n</input>', "text used without the warning");
}

{
  const { warnings } = await run([prompt("a")], [[{ type: "message_end", message: { role: "assistant", stopReason: "length" } }], answer("whole")]);
  assert(warnings === "", "complete answer after an empty cut off one: no warning");
}

{
  const { warnings } = await run([prompt("a", { validator: VALIDATOR })], [cut("BAD"), answer("good")]);
  assert(warnings === "", "complete answer after a rejected cut off one: no warning");
}

{
  const { warnings } = await run([prompt("a", { validator: VALIDATOR })], [answer("BAD"), cut("good")]);
  assert(warnings === `- a: the answer ${LIMIT}`, "accepted cut off answer after a rejection: warning");
}

{
  const { result, warnings } = await run([prompt("a", { validator: VALIDATOR })], Array(10).fill(cut("BAD")));
  assert(result.failed === true && warnings === `- a: the answer ${LIMIT}`, "last rejected answer cut off: warning in the report of the failed run");
}

console.log("\nloop");

{
  const { warnings } = await run([loop()], [cut("MORE"), answer("DONE")]);
  assert(warnings === `- l -> Iter 1: a: the answer ${LIMIT}`, `cut off answer in a loop: warning (${warnings})`);
}

{
  const { result, warnings } = await run([loop({ summary: {} })], [answer("MORE"), cut("SUM"), answer("DONE"), answer("SUM2")]);
  assert(warnings === `- l: the summary of iteration 1 ${LIMIT}`, `cut off summary: warning (${warnings})`);
  assert(result.steps[0].summary.endsWith("\n\nSUM2"), "summary stored without the warning");
}

{
  const { warnings } = await run([loop({ summary: { validator: VALIDATOR } })], [answer("DONE"), cut("BAD"), answer("SUM")]);
  assert(warnings === "", "complete summary after a rejected cut off one: no warning");
}

{
  const { warnings } = await run([loop({ max: 1, summary: {} })], [answer("MORE"), cut("SUM")]);
  assert(warnings === `- l: the summary of iteration 1 ${LIMIT}`, "loop that reached max: warning");
}

{
  const { result, warnings } = await run([loop({ summary: {}, children: [prompt("a", { validator: VALIDATOR })] })], [answer("MORE"), cut("SUM"), ...Array(10).fill(answer("BAD"))]);
  assert(result.failed === true && warnings === `- l: the summary of iteration 1 ${LIMIT}`, `loop that failed in a later round: warning (${warnings})`);
}

{
  const { result, warnings } = await run([loop({ summary: {}, input: "{l:output}", inputEscapeCondition: "SUM" })], [answer("MORE"), cut("SUM")]);
  assert(!result.failed && warnings === `- l: the summary of iteration 1 ${LIMIT}`, `loop ended by its input: warning (${warnings})`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
