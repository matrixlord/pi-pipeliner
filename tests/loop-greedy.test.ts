// Tests for greedy loops: an escape-condition child that misses its condition stops new
// children from starting, the summary still runs, the next iteration runs the children
// that missed first and erases the outputs of escape-condition children that did not run.

import { registerExecutor } from "../executor/registry.js";
import { registerBuiltinExecutors } from "../executor/builtin/index.js";
import { executeLoop } from "../executor/loop.js";
import { childOrder } from "../executor/greedy-order.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

type Plan = Record<string, { ms?: number; outputs?: string[] }>;

function makeRunner(plan: Plan) {
  const events: string[] = [];
  const seen: Record<string, Record<string, string>[]> = {};
  const calls: Record<string, number> = {};
  const run = async (step: any, _base: string, vars: Record<string, string>) => {
    const p = plan[step.id] ?? {};
    const call = calls[step.id] = (calls[step.id] ?? 0) + 1;
    events.push(`start:${step.id}`);
    (seen[step.id] ??= []).push({ ...vars });
    await sleep(p.ms ?? 1);
    events.push(`end:${step.id}`);
    const outputs = p.outputs ?? ["OK"];
    const output = outputs[Math.min(call, outputs.length) - 1];
    return { stepId: step.id, output, promptUsed: "", variableResolutions: [], timestamp: Date.now() };
  };
  return { events, seen, run };
}

const child = (id: string, extra: any = {}) => ({ id, type: "prompt", path: "dummy.md", ...extra });

const reviewLoop = (children: any[], extra: any = {}) => ({
  id: "loop", type: "loop", max: 5, greedy: true,
  outputEscapeCondition: { r1: "OK", r2: "OK", r3: "OK" },
  children, ...extra,
});

const iterations = (events: string[]) => {
  const result: string[][] = [];
  for (const e of events) {
    if (!e.startsWith("start:")) continue;
    const id = e.slice(6);
    if (id === "dev") result.push([]);
    result[result.length - 1].push(id);
  }
  return result;
};

const before = (events: string[], a: string, b: string, from = 0) => {
  const ia = events.indexOf(a, from);
  const ib = events.indexOf(b, from);
  return ia !== -1 && ib !== -1 && ia < ib;
};

console.log("Child order");

{
  const children: any[] = [child("dev"), child("r1"), child("notes"), child("r2"), child("r3")];
  const escape = new Set(["r1", "r2", "r3"]);
  assert(JSON.stringify(childOrder(children, escape, new Set())) === "[0,1,2,3,4]", "nothing to run first: declaration order");
  assert(JSON.stringify(childOrder(children, escape, new Set(["r3"]))) === "[0,4,2,1,3]", "r3 moves to the first escape slot; dev and notes keep their slots");
  assert(JSON.stringify(childOrder(children, escape, new Set(["r2", "r3"]))) === "[0,3,2,4,1]", "children that run first keep declaration order among themselves");
  assert(JSON.stringify(childOrder(children, escape, new Set(["r1", "r2", "r3"]))) === "[0,1,2,3,4]", "all run first: declaration order");
}

console.log("\nSync children: stop at the first miss, run it first next iteration");

{
  const { events, run } = makeRunner({ r2: { outputs: ["NO", "OK"] } });
  const loop: any = reviewLoop([child("dev"), child("r1"), child("r2"), child("r3")]);
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const its = iterations(events);
  assert(JSON.stringify(its[0]) === JSON.stringify(["dev", "r1", "r2"]), "iteration 1 stops after r2 misses; r3 does not start");
  assert(JSON.stringify(its[1]) === JSON.stringify(["dev", "r2", "r1", "r3"]), "iteration 2 runs dev, then r2, then the others");
  assert(result.iterations === 2 && result.stoppedBecause === "output_escape_condition_met", "loop exits when every escape child passes in one iteration");
  const ids = result.childrenResults.map((r: any) => r.stepId);
  assert(JSON.stringify(ids.slice(3)) === JSON.stringify(["dev", "r1", "r2", "r3"].map(s => `iteration_2.${s}`)), "results keep declaration order");
}

{
  const { events, run } = makeRunner({ r2: { outputs: ["NO", "NO", "OK"] }, r3: { outputs: ["NO", "OK"] } });
  const loop: any = reviewLoop([child("dev"), child("r1"), child("r2"), child("r3")]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const its = iterations(events);
  assert(JSON.stringify(its[1]) === JSON.stringify(["dev", "r2"]), "a child that misses again stops the iteration at once");
  assert(JSON.stringify(its[2]) === JSON.stringify(["dev", "r2", "r1", "r3"]), "skipped children run after the one that missed");
  assert(JSON.stringify(its[3]) === JSON.stringify(["dev", "r3", "r1", "r2"]), "the next miss runs first in the following iteration");
}

console.log("\nOutputs of escape children that did not run are erased");

{
  const { seen, run } = makeRunner({ r1: { outputs: ["R1-1", "OK"] }, r2: { outputs: ["NO", "NO", "OK"] }, r3: { outputs: ["R3-OK"] } });
  const loop: any = reviewLoop([child("dev", { async: false }), child("r1", { async: true }), child("r2", { async: true }), child("r3", { async: true })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const dev = seen.dev;
  assert(dev[1]["loop:r1:output"] === "R1-1" && dev[1]["loop:r3:output"] === "R3-OK", "iteration 2 dev sees every output of iteration 1");
  assert(dev[2]["loop:r2:output"] === "NO", "iteration 3 dev sees the output of the child that ran in iteration 2");
  assert(!("loop:r3:output" in dev[2]), "iteration 3 dev does not see r3's iteration 1 output: r3 did not run in iteration 2");
  assert(dev[2]["loop:r1:output"] === "OK", "r1 ran first in iteration 2, so its output stays");
}

console.log("\nAsync children: none is stopped; those that missed run first, the rest after them");

{
  const { events, run } = makeRunner({
    r1: { ms: 30, outputs: ["NO", "OK"] },
    r2: { ms: 5 },
    r3: { ms: 20, outputs: ["NO", "OK"] },
  });
  const loop: any = reviewLoop([child("dev"), child("r1", { async: true }), child("r2", { async: true }), child("r3", { async: true })]);
  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const its = iterations(events);
  assert(JSON.stringify(its[0]) === JSON.stringify(["dev", "r1", "r2", "r3"]), "iteration 1 starts every async child");
  assert(events.indexOf("end:r1") < events.indexOf("start:dev", 1) && events.indexOf("end:r2") < events.indexOf("start:dev", 1), "running children finish after a miss, none is stopped");
  const second = events.indexOf("start:dev", 1);
  assert(JSON.stringify(its[1]) === JSON.stringify(["dev", "r1", "r3", "r2"]), "iteration 2 starts r1 and r3, then r2");
  assert(before(events, "start:r3", "end:r1", second), "r1 and r3 run together");
  assert(before(events, "end:r1", "start:r2", second) && before(events, "end:r3", "start:r2", second), "r2 starts after r1 and r3 finish");
  assert(result.iterations === 2 && result.stoppedBecause === "output_escape_condition_met", "loop exits in iteration 2");
}

{
  const { events, run } = makeRunner({ r1: { ms: 10, outputs: ["NO", "NO", "OK"] }, r3: { ms: 20, outputs: ["NO", "NO", "OK"] } });
  const loop: any = reviewLoop([child("dev"), child("r1", { async: true }), child("r2", { async: true }), child("r3", { async: true })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const its = iterations(events);
  assert(JSON.stringify(its[1]) === JSON.stringify(["dev", "r1", "r3"]), "a miss in the first group: r2 does not start");
  assert(JSON.stringify(its[2]) === JSON.stringify(["dev", "r1", "r3", "r2"]), "both misses run first again");
}

{
  const { events, run } = makeRunner({ r1: { outputs: ["NO", "OK"] }, r2: { outputs: ["NO", "OK"] }, r3: { outputs: ["NO", "OK"] } });
  const loop: any = reviewLoop([child("dev"), child("r1", { async: true }), child("r2", { async: true }), child("r3", { async: true })]);
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const second = events.indexOf("start:dev", 1);
  assert(before(events, "start:r3", "end:r1", second) && before(events, "start:r3", "end:r2", second), "all missed: all run together");
}

console.log("\nSummary runs after a greedy stop");

{
  const prompts: string[] = [];
  registerBuiltinExecutors();
  registerExecutor({
    type: "fakesum_greedy",
    async execute() { return { stepId: "x", output: "", timestamp: Date.now() }; },
    async summarize(prompt: string) {
      prompts.push(prompt);
      return { output: "summary", reply: async () => "summary", dispose: () => {} };
    },
  } as any, "global");
  const { run } = makeRunner({ r1: { outputs: ["R1-MISS", "OK"] } });
  const loop: any = reviewLoop([child("dev"), child("r1"), child("r2"), child("r3")], { summary: { type: "fakesum_greedy" } });
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  assert(prompts.length === 2, "summary runs in the stopped iteration and the last one");
  assert(prompts[0].includes("R1-MISS"), "the stopped iteration's summary gets the miss");
}

console.log("\nNot greedy: every child runs");

{
  const { events, run } = makeRunner({ r1: { outputs: ["NO", "OK"] } });
  const loop: any = reviewLoop([child("dev"), child("r1"), child("r2"), child("r3")], { greedy: false });
  await executeLoop(loop, "/tmp", {}, { isDebug: false }, run as any, "loop");
  const its = iterations(events);
  assert(JSON.stringify(its) === JSON.stringify([["dev", "r1", "r2", "r3"], ["dev", "r1", "r2", "r3"]]), "every child runs in declaration order");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
