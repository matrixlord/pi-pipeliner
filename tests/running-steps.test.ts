// Tests for the running steps line (every running step and summarizer, its full path and elapsed time).

import { registerExecutor } from "../executor/registry.js";
import { executePipeline } from "../executor/executor.js";
import { RunningSteps } from "../executor/running-steps.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

let ctx: any;
const snapshots: Record<string, { lines: string[] }> = {};
const snapshot = (key: string) => { snapshots[key] = { lines: ctx.runningSteps.lines() }; };

registerExecutor({
  type: "fake",
  async execute(step: any) {
    await sleep(step.ms ?? 1);
    if (step.snap) snapshot(step.snap);
    if (step.throws) throw new Error(`${step.id} threw`);
    return { stepId: step.id, output: step.out ?? `${step.id} out`, timestamp: Date.now() };
  },
  async summarize() {
    snapshot("summary");
    return { output: "merged", reply: async () => "merged", dispose() {} };
  },
} as any, "global");

const newCtx = () => {
  const calls: Array<{ method: string; args: any[] }> = [];
  const record = (method: string) => (...args: any[]) => { calls.push({ method, args }); };
  ctx = {
    isDebug: false,
    ui: { notify: record("notify"), setStatus: record("setStatus"), setWorkingMessage: record("setWorkingMessage") },
    runningSteps: new RunningSteps(),
  };
  return calls;
};

console.log("RunningSteps lists running entries with elapsed time, in start order");
{
  const running = new RunningSteps();
  const now = Date.now();
  const endA = running.start('Step "a" (fake) – a');
  running.start('Step "b" (fake) – l 1/3 -> b');
  assert(JSON.stringify(running.lines(now + 61_000)) === JSON.stringify(['Step "a" (fake) – a – 1m 1s', 'Step "b" (fake) – l 1/3 -> b – 1m 1s']), "one line per running entry with label and elapsed time");
  endA();
  assert(JSON.stringify(running.lines(now)) === JSON.stringify(['Step "b" (fake) – l 1/3 -> b – 0s']), "finished entry is removed");
  endA();
  assert(running.lines(now).length === 1, "finishing twice removes nothing else");
}

console.log("\nParallel steps in a loop are listed together with their full paths");
{
  const calls = newCtx();
  await executePipeline([
    { id: "l", type: "loop", max: 3, outputEscapeCondition: { b: "b out" }, children: [
      { id: "a", type: "fake", ms: 200, async: true },
      { id: "b", type: "fake", ms: 50, snap: "parallel" },
    ] },
  ] as any, "", "/tmp/p.json", ctx);
  const lines = snapshots.parallel.lines;
  assert(lines.length === 2, "async and sync children listed while both run, the loop itself is not");
  assert(lines[0] === 'Step "a" (fake) – l 1/3 -> a – 0s', `async child line: ${lines[0]}`);
  assert(lines[1] === 'Step "b" (fake) – l 1/3 -> b – 0s', `sync child line: ${lines[1]}`);
  assert(ctx.runningSteps.lines().length === 0, "nothing listed after the pipeline ends");
  assert(!calls.some(c => c.method === "setStatus"), "no footer status is set");
  assert(!calls.some(c => c.method === "notify"), "no step or loop notifications");
}

console.log("\nTop-level steps are listed with their ids as paths");
{
  newCtx();
  await executePipeline([
    { id: "bg", type: "fake", ms: 150, async: true },
    { id: "top", type: "fake", ms: 30, snap: "top" },
  ] as any, "", "/tmp/p.json", ctx);
  assert(JSON.stringify(snapshots.top.lines) === JSON.stringify(['Step "bg" (fake) – bg – 0s', 'Step "top" (fake) – top – 0s']), `top-level lines: ${JSON.stringify(snapshots.top.lines)}`);
}

console.log("\nA running summarizer is listed");
{
  newCtx();
  await executePipeline([
    { id: "outer", type: "loop", max: 2, outputEscapeCondition: { inner: "merged" }, children: [
      { id: "inner", type: "loop", max: 2, summary: { type: "fake" }, outputEscapeCondition: { w: "w out" }, children: [
        { id: "w", type: "fake" },
      ] },
    ] },
  ] as any, "", "/tmp/p.json", ctx);
  assert(JSON.stringify(snapshots.summary.lines) === JSON.stringify(["Summarizer (fake) – outer 1/2 -> inner 1/2 -> summary – 0s"]), `summarizer line: ${JSON.stringify(snapshots.summary.lines)}`);
  assert(ctx.runningSteps.lines().length === 0, "summarizer removed after it ends");
}

console.log("\nA step that throws is removed from the list");
{
  newCtx();
  let threw = false;
  try {
    await executePipeline([{ id: "boom", type: "fake", throws: true }] as any, "", "/tmp/p.json", ctx);
  } catch {
    threw = true;
  }
  assert(threw && ctx.runningSteps.lines().length === 0, "thrown step not listed");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
