// Tests for async top-level steps and the wait step: they behave like async loop children.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { registerExecutor } from "../executor/registry.js";
import { executePipeline } from "../executor/executor.js";
import { executeLoop } from "../executor/loop.js";
import { generateReport } from "../reporter/report.js";
import { debugLog, initDebugLogger, resetDebugLogger, getLogPath } from "../debug-logger.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

let events: string[] = [];
let seen: Record<string, Record<string, string>> = {};

registerExecutor({
  type: "fake",
  async execute(step: any, ctx: any) {
    events.push(`start:${step.id}`);
    seen[step.id] = { ...ctx.variables };
    if (step.log) debugLog(`${step.id} first line`);
    await sleep(step.ms ?? 1);
    if (step.log) debugLog(`${step.id} last line`);
    events.push(`end:${step.id}`);
    if (step.throws) throw new Error(`${step.id} threw`);
    if (step.fail) return { stepId: step.id, output: "", failed: true, failReason: `${step.id} failed`, timestamp: Date.now() };
    return { stepId: step.id, output: step.out ?? `${step.id} out`, timestamp: Date.now() };
  },
} as any, "global");

const fake = (id: string, extra: any = {}) => ({ id, type: "fake", ...extra });
const wait = (id: string) => ({ id, type: "wait" });
const before = (a: string, b: string) => events.indexOf(a) !== -1 && events.indexOf(b) !== -1 && events.indexOf(a) < events.indexOf(b);

async function run(steps: any[], debugCtx: any = { isDebug: false }) {
  events = [];
  seen = {};
  return executePipeline(steps as any, "prompt", "/tmp/p.json", debugCtx);
}

console.log("Top level, example order: s1, s2, s3 async, s4 async, s5, s6 async");

{
  const result = await run([
    fake("s1", { ms: 5 }), fake("s2", { ms: 5 }), fake("s3", { ms: 300, async: true }), fake("s4", { ms: 250, async: true }),
    fake("s5", { ms: 10 }), fake("s6", { ms: 100, async: true }),
  ]);
  assert(before("end:s1", "start:s2"), "s2 starts after s1 finishes");
  assert(before("end:s2", "start:s3"), "s3 starts after s2 finishes");
  assert(before("start:s4", "end:s3"), "s4 starts while s3 runs");
  assert(before("start:s5", "end:s4") && before("start:s5", "end:s3"), "s5 starts while s3 and s4 run");
  assert(before("end:s5", "start:s6"), "s6 starts after s5 finishes");
  assert(["end:s3", "end:s4", "end:s6"].every(e => events.includes(e)), "the pipeline returns after every async step finishes");
  assert(!result.failed, "pipeline succeeds");
  assert(JSON.stringify(result.steps.map((s: any) => s.stepId)) === JSON.stringify(["s1", "s2", "s3", "s4", "s5", "s6"]), "results keep declared order, not finish order");
}

console.log("\nTop level: a step that references a running async step waits for it");

{
  await run([fake("a", { ms: 200, async: true, out: "A done" }), fake("b", { input: "{a:output}" })]);
  assert(before("end:a", "start:b"), "b starts after a finishes");
  assert(seen.b["a:output"] === "A done", "b sees a's output");
}

{
  await run([fake("a", { ms: 200, async: true }), { id: "l", type: "loop", max: 1, outputEscapeCondition: { c: "a out" }, children: [fake("c", { append: "{a:output}" })] }]);
  assert(before("end:a", "start:c"), "a loop whose child references a running async step waits before it starts");
}

{
  await run([fake("a", { ms: 200, async: true }), fake("b", { input: "{ab:output} {l:a:output}" })]);
  assert(before("start:b", "end:a"), "references to other ids or scopes do not wait");
}

console.log("\nTop level failures: start nothing new, let running async steps finish, then fail");

{
  const result = await run([fake("a", { ms: 40, async: true }), fake("b", { ms: 5, fail: true }), fake("c")]);
  assert(result.failed === true && result.failReason === "b failed", "a sync step failure fails the pipeline");
  assert(events.includes("end:a") && !events.includes("start:c"), "running async step finishes, nothing new starts");
  assert(JSON.stringify(result.steps.map((s: any) => s.stepId)) === JSON.stringify(["a", "b"]), "results of the steps that ran, in declared order");
}

{
  const result = await run([fake("a", { ms: 100, async: true, fail: true }), fake("b", { ms: 300 }), fake("c")]);
  assert(result.failed === true && result.failReason === "a failed", "an async step failure fails the pipeline");
  assert(events.includes("end:b") && !events.includes("start:c"), "running step finishes, nothing new starts");
}

{
  let error: any;
  events = [];
  try { await executePipeline([fake("a", { ms: 100, async: true, throws: true }), fake("b", { ms: 300 }), fake("c")] as any, "", "/tmp/p.json", { isDebug: false }); } catch (e) { error = e; }
  assert(error?.message === "a threw" && events.includes("end:b") && !events.includes("start:c"), "an async step's error is rethrown after running steps finish");
}

console.log("\nnoOutput result flag, top level");

{
  registerExecutor({
    type: "fake_nooutput",
    async execute(step: any) { return { stepId: step.id, output: "ignored", noOutput: true, timestamp: Date.now() }; },
  } as any, "global");
  await run([{ id: "n", type: "fake_nooutput" }, fake("c")]);
  assert(!("n:output" in seen.c), "a result with noOutput sets no output variable");
}

console.log("\nWait step, top level");

{
  const result = await run([fake("a", { ms: 300, async: true }), fake("b", { ms: 200, async: true }), wait("w"), fake("c")]);
  assert(before("end:a", "start:c") && before("end:b", "start:c"), "the step after a wait starts after every running async step finishes");
  assert(!("w:output" in (seen.c ?? {})), "a wait step sets no output variable");
  assert(JSON.stringify(result.steps.map((s: any) => s.stepId)) === JSON.stringify(["a", "b", "w", "c"]), "the wait step is in the results");
  const report = generateReport(result as any);
  assert(report.includes("wait Step: w"), "the report lists the wait step");
}

{
  const result = await run([wait("w"), fake("a")]);
  assert(!result.failed && events.join(",") === "start:a,end:a", "a wait with nothing running does not block");
}

{
  const result = await run([fake("a", { ms: 150, async: true, fail: true }), fake("x", { ms: 300, async: true }), wait("w"), fake("c")]);
  assert(result.failed === true && result.failReason === "a failed" && !events.includes("start:c"), "a wait on a failed async step stops the pipeline");
  assert(events.includes("end:x"), "the other running async step still finishes");
}

console.log("\nWait step in a loop");

{
  const loop: any = {
    id: "loop", type: "loop", max: 1, outputEscapeCondition: { c: "c out" },
    children: [fake("a", { ms: 40, async: true }), fake("b", { ms: 5 }), wait("w"), fake("c")],
  };
  events = [];
  const variables: Record<string, string> = {};
  const { executeStep } = await import("../executor/executor.js");
  const result = await executeLoop(loop, "/tmp", variables, { isDebug: false }, executeStep as any, "loop");
  assert(before("end:b", "start:c") && before("end:a", "start:c"), "the child after a wait starts after the running async child finishes");
  assert(before("start:b", "end:a"), "children before the wait still run alongside the async child");
  assert(!("loop:w:output" in variables), "a wait child sets no output variable");
  assert(result.childrenResults.some((r: any) => r.stepId === "iteration_1.w"), "the wait child is in the loop results");
  assert(result.stoppedBecause === "output_escape_condition_met", "loop completes");
}

{
  const prompts: string[] = [];
  registerExecutor({
    type: "fakesum_wait",
    async execute() { return { stepId: "x", output: "", timestamp: Date.now() }; },
    async summarize(prompt: string) { prompts.push(prompt); return { output: "summary", reply: async () => "summary", dispose: () => {} }; },
  } as any, "global");
  const loop: any = {
    id: "loop", type: "loop", max: 1, outputEscapeCondition: { c: "c out" }, summary: { type: "fakesum_wait" },
    children: [fake("a", { ms: 10, async: true }), wait("w"), fake("c")],
  };
  const { executeStep } = await import("../executor/executor.js");
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, executeStep as any, "loop");
  assert(prompts[0]?.includes("### a") && prompts[0]?.includes("### c") && !prompts[0]?.includes("### w"), "the summary has no section for the wait child");
}

console.log("\nDebug output, top level");

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-async-top-"));
  fs.mkdirSync(path.join(root, ".git"));
  resetDebugLogger();
  initDebugLogger(path.join(root, "pipeline.json"));
  await run([fake("a", { ms: 200, async: true, log: true }), fake("s", { ms: 5, log: true }), wait("w")], { isDebug: true });
  const lines = fs.readFileSync(getLogPath()!, "utf8").split("\n");
  const at = (text: string) => lines.findIndex(l => l.endsWith(text));
  assert(at("a last line") === at("a first line") + 1, "an async step's lines form one block");
  assert(at("s last line") < at("a first line"), "the sync step's lines come before the async block that finishes later");
  assert(lines.some(l => l.includes('Step "a" started async — its debug output is written when it finishes')), "the start of an async step is logged");
  assert(lines.some(l => l.includes('Step "w" waits for running async step(s): a')), "the wait step logs what it waits for");
  assert(lines.some(l => l.includes("Variable set: a:output")), "the async step's variable is set when it finishes");
  resetDebugLogger();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
