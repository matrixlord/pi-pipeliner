// Verifies that a failed pipeline names the real reason, in the result and in
// the report: imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePipeline } from "../executor/executor.js";
import { registerExecutor } from "../executor/registry.js";
import { generateReport } from "../reporter/report.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");
const REJECT = path.join(process.cwd(), "reject.sh");
fs.writeFileSync(REJECT, "echo wrong; exit 1");

registerExecutor({
  type: "own",
  validate: () => null,
  execute: async (step: any) => ({ stepId: step.id, output: "", failed: true, failReason: step.why, timestamp: Date.now() }),
} as any, "global");

const prompt = (overrides: Record<string, any> = {}): any => ({ id: "a", type: "prompt", path: "hello.md", retry: 1, ...overrides });
const loop = (child: any): any => ({ id: "l", type: "loop", max: 2, outputEscapeCondition: { a: "DONE" }, children: [child] });

const realSetTimeout = globalThis.setTimeout;

async function run(step: any, replies: Array<string | Error>, credentials: boolean, events: any[][] = []) {
  (globalThis as any).__piMock = { replies: [...replies], events: [...events] };
  (globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => realSetTimeout(fn, ms === 10_000 ? 0 : ms, ...args);
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: (provider: string, id: string) => (id === "known" ? { provider, id } : undefined), hasConfiguredAuth: () => credentials },
    ui: { notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {} },
  };
  const result: any = await executePipeline([step], "go", path.join(process.cwd(), "x.json"), debugCtx);
  globalThis.setTimeout = realSetTimeout;
  delete (globalThis as any).__piMock;
  return { result, report: generateReport(result) };
}

async function check(name: string, step: any, reason: string, status: string, replies: Array<string | Error> = [], credentials = true, events: any[][] = []) {
  console.log(name);
  const direct = await run(step, replies, credentials, events);
  assert(direct.result.failed === true && direct.result.failReason === `Step "a" ${reason}`, `reason: ${direct.result.failReason}`);
  assert(direct.report.includes(`Failure reason: Step "a" ${reason}\n`) && direct.report.includes(`  Status: FAILED: ${status}\n`), "report shows it at the top and in the step");
  const inLoop = await run(loop(step), replies, credentials, events);
  assert(inLoop.result.failed === true && inLoop.result.failReason === `Child step "a" in loop "l" (iteration 1) ${reason}`, `in a loop: ${inLoop.result.failReason}`);
}

const NOT_FOUND = '"x/none" not found in model catalog';
const NO_CREDENTIALS = 'no credentials configured for "x/known"';
const NO_KEY = "No API key found for lmstudio.";
const PROVIDER_ERROR = [{ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "401: bad key" } }];
const NO_ANSWER = [{ type: "message_end", message: { role: "assistant", stopReason: "stop" } }];
const COMPACTION = [{ type: "compaction_start" }, { type: "compaction_end", result: {} }];
const TOOL_LOOP = [...Array(10).fill({ type: "tool_execution_start", toolName: "read", args: { path: "a" } }), { type: "message_end", message: { role: "assistant", stopReason: "aborted", errorMessage: "Request was aborted" } }];
const THINKING_ONLY = [{ type: "message_end", message: { role: "assistant", stopReason: "stop", usage: { input: 1, output: 5 } } }];
const CUT_OFF = [{ type: "message_end", message: { role: "assistant", stopReason: "length" } }];
const SAME_CALL = "same tool call 10 times in a row";

await check("unknown model", prompt({ model: "x/none" }), `failed: ${NOT_FOUND}`, NOT_FOUND);
await check("\nmodel without credentials", prompt({ model: "x/known" }), `failed: ${NO_CREDENTIALS}`, NO_CREDENTIALS, [], false);
await check("\nmodel error on every attempt", prompt(), `failed: ${NO_KEY}`, NO_KEY, [new Error(NO_KEY), new Error(NO_KEY)]);
await check("\nprovider error on every attempt", prompt(), "failed: 401: bad key", "401: bad key", ["", ""], true, [PROVIDER_ERROR, PROVIDER_ERROR]);
await check("\npartial answer before a provider error on every attempt", prompt(), "failed: 401: bad key", "401: bad key", ["partial", "partial"], true, [PROVIDER_ERROR, PROVIDER_ERROR]);
await check("\nno answer after a provider error", prompt(), "returned no response from model", "no response from model", ["", ""], true, [PROVIDER_ERROR]);
await check("\nprovider error after a rejected answer", prompt({ validator: REJECT }), "failed: 401: bad key", "401: bad key", ["wrong answer", "partial", "wrong answer"], true, [NO_ANSWER, PROVIDER_ERROR, NO_ANSWER, PROVIDER_ERROR]);
await check("\nno answer after a provider error in the same attempt", prompt(), "returned no response from model", "no response from model", [], true, [[...PROVIDER_ERROR, ...COMPACTION], NO_ANSWER, [...PROVIDER_ERROR, ...COMPACTION], NO_ANSWER]);
await check("\nno answer on every attempt", prompt(), "returned no response from model", "no response from model", ["", ""]);
await check("\nrepeated tool call on every attempt", prompt(), `failed: ${SAME_CALL}`, SAME_CALL, [], true, [TOOL_LOOP, TOOL_LOOP]);
for (const [name, first] of [["a compaction", COMPACTION], ["thinking only", THINKING_ONLY], ["a cut off answer", CUT_OFF]] as Array<[string, any[]]>) {
  await check(`\nrepeated tool call after ${name}`, prompt(), `failed: ${SAME_CALL}`, SAME_CALL, [], true, [first, TOOL_LOOP, first, TOOL_LOOP]);
}
await check("\nrepeated tool call after a rejected answer", prompt({ validator: REJECT }), `failed: ${SAME_CALL}`, SAME_CALL, ["wrong answer", "", "wrong answer", ""], true, [NO_ANSWER, TOOL_LOOP, NO_ANSWER, TOOL_LOOP]);
await check("\nno answer after a repeated tool call", prompt(), "returned no response from model", "no response from model", [], true, [TOOL_LOOP, NO_ANSWER]);
await check("\nprovider error after a repeated tool call", prompt(), "failed: 401: bad key", "401: bad key", [], true, [TOOL_LOOP, PROVIDER_ERROR]);
await check("\nplugin step without a reason", { id: "a", type: "own" }, "failed", "unknown");

console.log("\nlast answer rejected by the validator");
{
  const { result } = await run(prompt({ validator: REJECT }), Array(9).fill("wrong answer"), true, Array(10).fill(NO_ANSWER));
  assert(result.failReason === 'Step "a" output validation failed after 10 attempts', `empty answer: ${result.failReason}`);
}

console.log("\nplugin step with a reason");
{
  const { result } = await run({ id: "a", type: "own", why: "disk full" }, [], true);
  assert(result.failReason === "disk full", "its reason is used as it is");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
