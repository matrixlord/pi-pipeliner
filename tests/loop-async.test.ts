// Tests for async loop children: an async child runs in the background while the loop
// moves on; a child that references a running async child waits for it; every async
// child finishes before the escape check, the summary and the next iteration.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { registerExecutor } from "../executor/registry.js";
import { registerBuiltinExecutors } from "../executor/builtin/index.js";
import { executeLoop } from "../executor/loop.js";
import { debugLog, initDebugLogger, resetDebugLogger, getLogPath } from "../debug-logger.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

type Plan = Record<string, { ms?: number; output?: string; fail?: boolean; throws?: boolean; log?: boolean }>;

function makeRunner(plan: Plan) {
  const events: string[] = [];
  const seen: Record<string, Record<string, string>> = {};
  const run = async (step: any, _base: string, vars: Record<string, string>) => {
    const p = plan[step.id] ?? {};
    events.push(`start:${step.id}`);
    seen[step.id] = { ...vars };
    if (p.log) debugLog(`${step.id} first line`);
    await sleep(p.ms ?? 1);
    if (p.log) debugLog(`${step.id} last line`);
    events.push(`end:${step.id}`);
    if (p.throws) throw new Error(`${step.id} threw`);
    if (p.fail) return { stepId: step.id, output: "", failed: true, failReason: `${step.id} failed`, timestamp: Date.now() };
    return { stepId: step.id, output: p.output ?? `${step.id} out`, promptUsed: "", variableResolutions: [], timestamp: Date.now() };
  };
  return { events, seen, run };
}

const child = (id: string, extra: any = {}) => ({ id, type: "prompt", path: "dummy.md", ...extra });

const loopOf = (children: any[], extra: any = {}) => ({
  id: "loop", type: "loop", max: 1, outputEscapeCondition: { s1: "never" }, children, ...extra,
});

const before = (events: string[], a: string, b: string) => events.indexOf(a) !== -1 && events.indexOf(b) !== -1 && events.indexOf(a) < events.indexOf(b);

console.log("Example order: s1, s2, s3 async, s4 async, s5, s6 async");

{
  const { events, run } = makeRunner({ s1: { ms: 5 }, s2: { ms: 5 }, s3: { ms: 60 }, s4: { ms: 40 }, s5: { ms: 10 }, s6: { ms: 20 } });
  const loop: any = loopOf([child("s1"), child("s2"), child("s3", { async: true }), child("s4", { async: true }), child("s5"), child("s6", { async: true })], { max: 2 });
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");

  assert(before(events, "end:s1", "start:s2"), "s2 starts after s1 finishes");
  assert(before(events, "end:s2", "start:s3"), "s3 starts after s2 finishes");
  assert(before(events, "start:s3", "start:s4") && before(events, "start:s4", "end:s3"), "s4 starts while s3 runs");
  assert(before(events, "start:s5", "end:s4") && before(events, "start:s5", "end:s3"), "s5 starts while s3 and s4 run");
  assert(before(events, "end:s5", "start:s6"), "s6 starts after s5 finishes");
  const firstIteration = events.slice(0, 12);
  const secondStart = events.indexOf("start:s1", 1);
  assert(secondStart === 12 && ["end:s3", "end:s4", "end:s6"].every(e => firstIteration.includes(e)), "next iteration starts only after every async child finishes");
  assert(result.iterations === 2 && result.stoppedBecause === "max_iterations_reached", "loop runs both iterations");
  const ids = result.childrenResults.map((r: any) => r.stepId);
  assert(JSON.stringify(ids.slice(0, 6)) === JSON.stringify(["s1", "s2", "s3", "s4", "s5", "s6"].map(s => `iteration_1.${s}`)), "children results keep declared order, not finish order");
}

console.log("\nA child that references a running async child waits for it");

{
  const { events, seen, run } = makeRunner({ a: { ms: 30, output: "A done" }, b: { ms: 5 } });
  const loop: any = loopOf([child("a", { async: true }), child("b", { append: "{loop:a:output}" })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");

  assert(before(events, "end:a", "start:b"), "b starts after a finishes");
  assert(seen.b["loop:a:output"] === "A done", "b sees a's output from this iteration");
}

{
  const { events, run } = makeRunner({ a: { ms: 30 }, b: { ms: 5 } });
  const loop: any = loopOf([child("a", { async: true }), child("b", { async: true, prepend: ["x", "{loop:a:output}"] })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(before(events, "end:a", "start:b"), "an async child referencing a running async child waits too");
}

{
  const { events, run } = makeRunner({ a: { ms: 30 }, b: { ms: 5 } });
  const loop: any = loopOf([child("a", { async: true }), { id: "b", type: "loop", max: 1, outputEscapeCondition: { c: "x" }, children: [child("c", { input: "{loop:a:output}" })] }]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(before(events, "end:a", "start:b"), "a nested loop whose child references a running async child waits");
}

{
  const { events, run } = makeRunner({ a: { ms: 30 }, b: { ms: 5 } });
  const loop: any = loopOf([child("a", { async: true }), child("b", { append: "{loop:a:inner:output}" })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(before(events, "end:a", "start:b"), "a reference into a running async child's scope waits");
}

{
  const { events, run } = makeRunner({ ab: { ms: 30 }, b: { ms: 5 } });
  const loop: any = loopOf([child("ab", { async: true }), child("b", { append: "{loop:a:output} {other:ab:output} {loop:abc:output}" })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(before(events, "start:b", "end:ab"), "references to other ids or scopes do not wait");
}

console.log("\nEscape condition and summary run after every async child finishes");

{
  const { events, run } = makeRunner({ s1: { ms: 5 }, late: { ms: 30, output: "DONE" } });
  const loop: any = loopOf([child("late", { async: true }), child("s1")], { max: 3, outputEscapeCondition: { late: "DONE" } });
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(result.stoppedBecause === "output_escape_condition_met" && result.iterations === 1, "escape condition sees the async child's output in the same iteration");
  assert(events.filter(e => e === "start:s1").length === 1, "no second iteration");
}

{
  const prompts: string[] = [];
  registerBuiltinExecutors();
  registerExecutor({
    type: "fakesum_async",
    async execute() { return { stepId: "x", output: "", timestamp: Date.now() }; },
    async summarize(prompt: string) {
      prompts.push(prompt);
      return { output: "summary", reply: async () => "summary", dispose: () => {} };
    },
  } as any, "global");
  const { run } = makeRunner({ a: { ms: 30, output: "A-OUT" }, b: { ms: 5, output: "B-OUT" } });
  const loop: any = loopOf([child("a", { async: true }), child("b")], { summary: { type: "fakesum_async" } });
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const prompt = prompts[0] ?? "";
  assert(prompt.includes("A-OUT") && prompt.includes("B-OUT"), "summary gets the async child's output");
  assert(prompt.indexOf("A-OUT") < prompt.indexOf("B-OUT"), "summary lists outputs in declared order");
}

console.log("\nFailures: start nothing new, let running async children finish, then fail");

{
  const { events, run } = makeRunner({ a: { ms: 40 }, b: { ms: 5, fail: true }, c: {} });
  const loop: any = loopOf([child("a", { async: true }), child("b"), child("c")], { max: 3 });
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(result.failed === true && result.stoppedBecause === "child_step_failed", "sync child failure fails the loop");
  assert(result.failReason === "b failed", "fail reason comes from the failed child");
  assert(!events.includes("start:c"), "no child starts after the failure");
  assert(events.includes("end:a"), "running async child finishes before the loop returns");
  assert(result.iterations === 1, "no further iteration");
  const ids = result.childrenResults.map((r: any) => r.stepId);
  assert(JSON.stringify(ids) === JSON.stringify(["iteration_1.a", "iteration_1.b"]), "results of ran children kept in declared order");
}

{
  const { events, run } = makeRunner({ a: { ms: 5, fail: true }, b: { ms: 30 }, c: {} });
  const loop: any = loopOf([child("a", { async: true }), child("b"), child("c")]);
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(result.failed === true && result.failReason === "a failed", "async child failure fails the loop");
  assert(events.includes("end:b") && !events.includes("start:c"), "running sync child finishes, nothing new starts");
}

{
  const { events, run } = makeRunner({ a: { ms: 30, fail: true }, b: { ms: 5 } });
  const loop: any = loopOf([child("a", { async: true }), child("b", { append: "{loop:a:output}" })]);
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(result.failed === true && !events.includes("start:b"), "a child waiting on a failed async child does not start");
}

{
  const { events, run } = makeRunner({ a: { ms: 5, throws: true }, b: { ms: 30 }, c: {} });
  const loop: any = loopOf([child("a", { async: true }), child("b"), child("c")]);
  let error: any;
  try { await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop"); } catch (e) { error = e; }
  assert(error?.message === "a threw", "an async child's error is rethrown");
  assert(events.includes("end:b") && !events.includes("start:c"), "error is rethrown after running children finish, nothing new starts");
}

{
  const { events, run } = makeRunner({ a: { ms: 30 }, b: { ms: 5, throws: true }, c: {} });
  const loop: any = loopOf([child("a", { async: true }), child("b"), child("c")]);
  let error: any;
  try { await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop"); } catch (e) { error = e; }
  assert(error?.message === "b threw" && events.includes("end:a") && !events.includes("start:c"), "a sync child's error is rethrown after running async children finish");
}

console.log("\nDebug output of an async child is written as one block when it finishes");

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-async-"));
  fs.mkdirSync(path.join(root, ".git"));
  resetDebugLogger();
  initDebugLogger(path.join(root, "pipeline.json"));
  const { run } = makeRunner({ a: { ms: 30, log: true }, b: { ms: 30, log: true }, c: { ms: 1 }, s: { ms: 10, log: true } });
  const loop: any = loopOf([child("a", { async: true }), child("b", { async: true }), child("c", { async: true }), child("s")]);
  await executeLoop(loop, "/tmp", {}, { isDebug: true }, run as any, "loop");
  const lines = fs.readFileSync(getLogPath()!, "utf8").split("\n");
  const at = (text: string) => lines.findIndex(l => l.endsWith(text));
  assert(at("a last line") === at("a first line") + 1, "a's lines form one block although b and s log while a runs");
  assert(lines[at("a first line") + 1].includes("a last line") && lines[at("a last line") + 1].includes("Loop variable updated: loop:a:output"), "a's block holds its lines and its variable update in order");
  assert(at("b last line") === at("b first line") + 1, "b's lines are not mixed with a's");
  assert(at("s first line") < at("a first line") && at("s last line") < at("a first line"), "the sync child's lines come before the async blocks that finish later");
  assert(at("started async — its debug output is written when it finishes") !== -1, "the start of an async child is logged");
  assert(lines.some(l => l.includes("Waiting for 2 running async child(ren) to finish: a, b")), "the wait at the end of the iteration lists running async children");
  resetDebugLogger();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("\nNo async children: children run one after another");

{
  const { events, run } = makeRunner({ a: { ms: 10 }, b: { ms: 1 }, c: { ms: 5 } });
  const loop: any = loopOf([child("a"), child("b"), child("c", { async: false })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(JSON.stringify(events) === JSON.stringify(["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"]), "strictly sequential");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
