import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { executeStep, executePipeline } from "../executor/executor.js";
import { executeLoop } from "../executor/loop.js";
import { registerExecutor } from "../executor/registry.js";
import { UsageTracker } from "../executor/usage-tracker.js";
import { addToPiTotals } from "../executor/pi-totals.js";
import { withDebugLogFile } from "../debug-logger.js";
import extension from "../index.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-usage-"));
const cwd = process.cwd();
process.chdir(dir);
fs.mkdirSync(path.join(dir, ".pi", "prompts"), { recursive: true });
fs.writeFileSync(path.join(dir, ".pi", "prompts", "hello.md"), "Test prompt");
const logFile = path.join(dir, "debug.log");
const usageLines = () => fs.readFileSync(logFile, "utf8").split("\n").filter((l) => l.includes("[usage]")).map((l) => l.replace(/^\[[^\]]+\] /, ""));
const resetLog = () => fs.writeFileSync(logFile, "");
const request = (over: any = {}) => ({ session: "s1", model: "m", input: 1, cacheRead: 2, cacheWrite5m: 3, cacheWrite1h: 4, output: 5, ...over });

console.log("UsageTracker: totals per model, long prompts apart");
{
  const tracker = new UsageTracker();
  assert(tracker.report() === "", "no section when nothing was recorded");
  const a = tracker.startStep(false);
  const b = tracker.startStep(false);
  a.record(request());
  b.record(request({ session: "s2", output: 50 }));
  a.record(request({ longPrompt: 100 }));
  a.record(request({ model: "other" }));
  b.incomplete("s2", "other", "why");
  assert(tracker.report() === [
    "Token usage per model:",
    "  m [prompts over 100 tokens]: uncached input=1, cached input=2, cache write 5m=3, cache write 1h=4, output=5",
    "  m: uncached input=2, cached input=4, cache write 5m=6, cache write 1h=8, output=55",
    "  other: uncached input=1, cached input=2, cache write 5m=3, cache write 1h=4, output=5 (incomplete: why)",
  ].join("\n"), "report sums every step's requests");
}

const plugin = {
  type: "counted",
  async execute(step: any, ctx: any) {
    ctx.usage.record(request({ session: step.id }));
    ctx.usage.record(request({ session: step.id }));
    if (step.boom) throw new Error("boom");
    if (step.fail) return { stepId: step.id, failed: true, failReason: "nope", timestamp: Date.now() };
    return { stepId: step.id, output: "DONE", timestamp: Date.now() };
  },
  async summarize(_prompt: string, _config: any, ctx: any) {
    ctx.usage.record(request({ session: "summary" }));
    return { output: "sum", reply: async () => { ctx.usage.record(request({ session: "summary" })); return "ok"; }, dispose() {} };
  },
};
registerExecutor(plugin, "global");

console.log("\nplugin steps: one debug line per session and model, totals on the run's tracker");
{
  resetLog();
  const usage = new UsageTracker();
  const steps: any[] = [{ id: "a", type: "counted" }, { id: "b", type: "counted", async: true }];
  await withDebugLogFile(logFile, () => executePipeline(steps, "", path.join(dir, "p.json"), { isDebug: true, usage }));
  assert(usageLines().join("\n") === ["a", "b"].map((s) => `  [usage] session ${s} m: uncached input=2, cached input=4, cache write 5m=6, cache write 1h=8, output=10`).join("\n"), "each step logs its session");
  assert(usage.report().includes("  m: uncached input=4, cached input=8, cache write 5m=12, cache write 1h=16, output=20"), "both steps in the totals");
}
{
  resetLog();
  const usage = new UsageTracker();
  let threw = false;
  try {
    await withDebugLogFile(logFile, () => executeStep({ id: "x", type: "counted", boom: true } as any, "/tmp", {}, { isDebug: true, usage }));
  } catch { threw = true; }
  assert(threw && usageLines().length === 1 && usage.report().includes("output=10"), "usage kept when the step throws");
}
{
  resetLog();
  const usage = new UsageTracker();
  await withDebugLogFile(logFile, () => executeStep({ id: "x", type: "counted" } as any, "/tmp", {}, { isDebug: false, usage }));
  assert(usageLines().length === 0 && usage.report().includes("output=10"), "no log line without --debug, totals still counted");
}

console.log("\nloop summaries are counted");
{
  resetLog();
  const usage = new UsageTracker();
  const loop: any = { id: "dev", type: "loop", max: 1, outputEscapeCondition: { w: "DONE" }, summary: { type: "counted" }, children: [{ id: "w", type: "counted" }] };
  await withDebugLogFile(logFile, () => executeLoop(loop, "/tmp/p.json", {}, { isDebug: true, usage }, executeStep as any, "dev"));
  assert(usageLines().length === 2 && usageLines()[1].includes("session summary m: uncached input=1"), "summary session logged");
  assert(usage.report().includes("output=15"), "child and summary in the totals");
}

console.log("\nprompt steps: every kind of pi request is recorded");
{
  resetLog();
  const model = { provider: "openai", id: "gpt", cost: { tiers: [{ inputTokensAbove: 1000 }] } };
  const counts = (input: number, cacheRead: number, cacheWrite: number, output: number, cacheWrite1h?: number) => ({ input, cacheRead, cacheWrite, output, ...(cacheWrite1h === undefined ? {} : { cacheWrite1h }) });
  const message = (usage: any, stopReason = "stop") => ({ type: "message_end", message: { role: "assistant", provider: "openai", model: "gpt", usage, stopReason } });
  const run = async (events: any[][], replies: any[] = ["done"], step: any = {}) => {
    (globalThis as any).__piMock = { replies, events };
    const usage = new UsageTracker();
    await withDebugLogFile(logFile, () => executeStep({ id: "p", type: "prompt", path: "hello.md", ...step } as any, "/tmp", {}, { isDebug: true, model, usage }));
    return usage.report().split("\n").slice(1);
  };
  let r = await run([[message(counts(1, 20, 300, 4, 200)), message(counts(1, 20, 300, 4, 200))]]);
  assert(r.length === 1 && r[0] === "  openai/gpt: uncached input=2, cached input=40, cache write 5m=200, cache write 1h=400, output=8", "cache writes split by lifetime");
  assert(usageLines().pop() === "  [usage] session mock-session openai/gpt: uncached input=2, cached input=40, cache write 5m=200, cache write 1h=400, output=8", "session line logged");

  r = await run([[message(counts(10, 990, 0, 1)), message(counts(10, 991, 0, 2))]]);
  assert(r.length === 2 && r[0].startsWith("  openai/gpt [prompts over 1000 tokens]: uncached input=10, cached input=991") && r[1].startsWith("  openai/gpt: uncached input=10, cached input=990"), "cached tokens count toward the long-prompt limit, exactly at the limit does not");

  const compaction = (usage: any) => [{ type: "compaction_start" }, { type: "compaction_end", result: usage ? { usage } : undefined }];
  r = await run([[message(counts(1, 0, 0, 1)), ...compaction(counts(100, 0, 0, 10))]]);
  assert(r[0] === "  openai/gpt: uncached input=101, cached input=0, cache write 5m=0, cache write 1h=0, output=11", "compaction request counted");
  r = await run([[...compaction(undefined)]]);
  assert(r[0].endsWith("(incomplete: compaction without token counts)"), "failed compaction marked incomplete");
  r = await run([[...compaction(counts(2000, 0, 0, 1))]]);
  assert(r.some((l) => l.includes("compaction may combine two shorter prompts")), "long compaction flagged");
  r = await run([[message(counts(1, 0, 0, 1)), { type: "compaction_end", result: undefined }]]);
  assert(!r[0].includes("incomplete"), "compaction_end without a started compaction ignored");

  r = await run([[message(counts(1, 0, 0, 1)), { type: "entry_appended", entry: { type: "usage", provider: "openai", model: "gpt", usage: counts(0, 500, 0, 1) } }]]);
  assert(r[0].includes("cached input=500") && r[0].endsWith("output=2"), "cache warming request counted");

  r = await run([[message(counts(5, 0, 0, 0), "aborted")]]);
  assert(r[0].includes("uncached input=5") && r[0].includes("incomplete: request ended without final token counts"), "aborted request marked incomplete");
}

console.log("\ngrand total: sums every model, child scopes add to their parents");
{
  const root = new UsageTracker();
  assert(root.grandTotal() === "Token usage grand total: uncached input=0, cached input=0, cache write 5m=0, cache write 1h=0, output=0, total=0", "zero when nothing was recorded");
  const child = root.child();
  const grandchild = child.child();
  root.startStep(false).record(request());
  child.startStep(false).record(request({ model: "other", longPrompt: 100 }));
  const g = grandchild.startStep(false);
  g.record(request());
  g.incomplete("s1", "m", "why");
  assert(grandchild.grandTotal() === "Token usage grand total: uncached input=1, cached input=2, cache write 5m=3, cache write 1h=4, output=5, total=15 (incomplete: why)", "grandchild: own requests only");
  assert(child.grandTotal() === "Token usage grand total: uncached input=2, cached input=4, cache write 5m=6, cache write 1h=8, output=10, total=30 (incomplete: why)", "child: own and grandchild's, across models");
  assert(root.grandTotal() === "Token usage grand total: uncached input=3, cached input=6, cache write 5m=9, cache write 1h=12, output=15, total=45 (incomplete: why)", "root: everything");
  assert(root.report().split("\n").length === 3, "per-model report still holds every model");
}

const grandLines = (file: string) => fs.readFileSync(file, "utf8").split("\n").filter((l) => l.includes("grand total")).map((l) => l.replace(/^\[[^\]]+\] /, ""));
const childLog = path.join(dir, "child.log");
registerExecutor({
  type: "nest",
  async execute(step: any, ctx: any) {
    const result = await ctx.helpers.withDebugLogFile(childLog, () =>
      ctx.helpers.executePipeline(step.children, "", path.join(dir, "child.json"), { ...ctx.debugCtx, isDebug: true }));
    return { stepId: step.id, output: "nested", timestamp: Date.now(), ...(result.failed ? { failed: true, failReason: result.failReason } : {}) };
  },
}, "global");

console.log("\nexecutePipeline: grand total at the end of every pipeline, nested pipelines included");
{
  resetLog();
  fs.writeFileSync(childLog, "");
  const usage = new UsageTracker();
  const steps: any[] = [
    { id: "a", type: "counted", async: true },
    { id: "n", type: "nest", children: [{ id: "c1", type: "counted" }, { id: "c2", type: "counted" }] },
  ];
  const result: any = await withDebugLogFile(logFile, () => executePipeline(steps, "", path.join(dir, "p.json"), { isDebug: true, usage }));
  assert(!result.failed, "pipeline succeeds");
  assert(grandLines(childLog).join("\n") === "Token usage grand total: uncached input=4, cached input=8, cache write 5m=12, cache write 1h=16, output=20, total=60", "child log: child's steps only");
  assert(grandLines(logFile).join("\n") === "Token usage grand total: uncached input=6, cached input=12, cache write 5m=18, cache write 1h=24, output=30, total=90", "parent log: own steps and child's");
  assert(usage.report().includes("  m: uncached input=6, cached input=12, cache write 5m=18, cache write 1h=24, output=30"), "run report includes the child pipeline");
}
{
  resetLog();
  fs.writeFileSync(childLog, "");
  const steps: any[] = [{ id: "n", type: "nest", children: [{ id: "c1", type: "counted" }, { id: "c2", type: "counted", fail: true }] }];
  const result: any = await withDebugLogFile(logFile, () => executePipeline(steps, "", path.join(dir, "p.json"), { isDebug: true }));
  assert(result.failed, "pipeline fails");
  assert(grandLines(childLog).join("\n") === "Token usage grand total: uncached input=4, cached input=8, cache write 5m=12, cache write 1h=16, output=20, total=60", "failed child logs its grand total");
  assert(grandLines(logFile).join("\n") === "Token usage grand total: uncached input=4, cached input=8, cache write 5m=12, cache write 1h=16, output=20, total=60", "failed parent logs its grand total, without a usage tracker in its context");
}
{
  resetLog();
  await withDebugLogFile(logFile, () => executePipeline([{ id: "a", type: "counted" }] as any, "", path.join(dir, "p.json"), { isDebug: false }));
  assert(grandLines(logFile).length === 0, "no grand total without --debug");
}

console.log("\npi's totals: every request is added once");
{
  const added: any[] = [];
  const pi: any = { appendUsage: (record: any) => { added.push(record); } };
  const tracker = (api: any) => new UsageTracker(undefined, (r) => addToPiTotals(api, r));
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

  tracker(pi).child().child().startStep(false).record(request({ longPrompt: 100 }));
  assert(JSON.stringify(added) === JSON.stringify([{
    kind: "pipeliner", provider: "pipeliner", model: "m",
    usage: { input: 1, output: 5, cacheRead: 2, cacheWrite: 7, cacheWrite1h: 4, totalTokens: 15, cost: zero },
  }]), `request without cost and provider, from a nested pipeline: ${JSON.stringify(added)}`);

  added.length = 0;
  tracker(pi).startStep(false).record(request({ model: "router/org/m", cost: { total: 0.25 } }));
  assert(added[0].provider === "router" && added[0].model === "org/m", "provider is the text before the first slash");
  assert(JSON.stringify(added[0].usage.cost) === JSON.stringify({ ...zero, total: 0.25 }), "cost of a step type that knows only the total");

  for (const [name, api] of [["pi without appendUsage", {}], ["pi that refuses the call after a session change", { appendUsage() { throw new Error("stale"); } }]] as const) {
    const refused = tracker(api);
    const result: any = await executePipeline([{ id: "a", type: "counted" }] as any, "", path.join(dir, "p.json"), { usage: refused });
    assert(!result.failed && refused.report().includes("output=10"), `${name}: pipeline succeeds, report complete`);
  }

  added.length = 0;
  const cost = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 };
  const message = { role: "assistant", provider: "openai", model: "gpt", stopReason: "stop", usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost } };
  (globalThis as any).__piMock = { replies: ["done"], events: [[{ type: "message_end", message }]] };
  fs.mkdirSync(path.join(dir, ".pi", "pipelines"));
  fs.writeFileSync(path.join(dir, ".pi", "pipelines", "totals.json"), JSON.stringify([{ id: "p", type: "prompt", path: "hello.md" }]));
  let handler: any;
  extension({ ...pi, on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
  await handler("totals", { ui: { notify() {}, setWidget() {}, setWorkingMessage() {} }, cwd: dir, isProjectTrusted: () => true });
  assert(added.length === 1 && added[0].provider === "openai" && JSON.stringify(added[0].usage.cost) === JSON.stringify(cost), "/pipe with a prompt step: the cost pi calculated");
}

delete (globalThis as any).__piMock;
process.chdir(cwd);
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
