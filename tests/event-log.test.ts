// Tests the .jsonl file that /pipe --debug writes next to the log: one JSON object per line, with its source.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import extension from "../index.js";
import { withDebugLogFile, debugLog, debugLogSection, resetDebugLogger } from "../debug-logger.js";
import { logEvent } from "../event-log.js";
import { executePipeline } from "../executor/executor.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-event-log-")));
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const pipeline = (name: string, steps: any[]) => write(`.pi/pipelines/${name}.json`, JSON.stringify(steps));

fs.mkdirSync(path.join(dir, ".git"));
write(".pi/prompts/ask.md", "Question");
write(".pi/scripts/check.sh", 'if [ "$(cat)" = good ]; then exit 0; fi\necho "say good"; exit 1\n');
fs.chmodSync(path.join(dir, ".pi/scripts/check.sh"), 0o755);
write(".pi/extensions/pipeliner-act/index.mjs", `import * as path from "node:path";
export const executor = {
  type: "act",
  async execute(step, ctx) {
    const { helpers } = ctx;
    const done = (more) => ({ stepId: step.id, output: "done " + step.id, timestamp: Date.now(), ...more });
    if (step.do === "throw") throw new Error("boom");
    if (step.do === "fail") return done({ failed: true, failReason: step.reason ?? "it broke" });
    if (step.do === "count") return done({ output: ctx.fullPath.includes("i 2/") ? "2" : "1" });
    if (step.do === "two") return done({ output: "2" });
    if (step.do === "skip") return done({ escaped: true });
    if (step.do === "inner") {
      await helpers.withDebugLogFile(path.join(process.cwd(), ".pi", "logs", "inner.log"), () =>
        helpers.executePipeline([{ id: "deep", type: "act" }], "inner text", "/x/inner.json", { ...ctx.debugCtx, isDebug: true }));
      return done();
    }
    helpers.debugLog("  plain line\\nsecond line");
    await new Promise((resolve) => setTimeout(resolve, step.ms ?? 1));
    helpers.logEvent("structured", { action: "act.done", rows: 3, level: "debug", step: "mine", seq: 0 });
    return done();
  },
};
`);

let handler: any;
extension({ on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
const cwd = process.cwd();
process.chdir(dir);

const ui = { notify() {}, setWorkingMessage() {}, setWidget() {} };
const ctx = {
  ui, cwd: dir, isIdle: () => true, isProjectTrusted: () => true,
  model: { id: "m1", provider: "p1" },
  modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
};
const run = async (args: string) => {
  const result = await handler(args, ctx);
  const log = /Full debug log: (.+)$/.exec(result.report)?.[1] ?? "";
  return { result, log, file: log.replace(/\.log$/, ".jsonl") };
};
const parse = (file: string): any[] => fs.readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
const newest = () => fs.readdirSync(path.join(dir, ".pi/logs")).filter((f) => f.endsWith(".jsonl")).sort().map((f) => path.join(dir, ".pi/logs", f)).pop()!;
const jsonFiles = () => (fs.existsSync(path.join(dir, ".pi/logs")) ? fs.readdirSync(path.join(dir, ".pi/logs")).filter((f) => f.endsWith(".jsonl")) : []);

try {
  console.log("Every step type of a run");
  {
    pipeline("all", [
      { id: "slow", type: "act", async: true, ms: 150 },
      { id: "quick", type: "act" },
      { id: "skipped", type: "act", do: "skip" },
      { id: "nested", type: "act", do: "inner" },
      { id: "sync", type: "wait" },
      { id: "round", type: "loop", max: 2, outputEscapeCondition: { child: "done child" }, children: [{ id: "child", type: "act" }] },
    ]);
    const { log, file } = await run("--debug all my text");
    const events = parse(file);
    const by = (action: string, step?: string) => events.filter((e) => e["event.action"] === action && (step === undefined || e.pipeliner.step === step));
    assert(events.every((e) => e["@timestamp"] && e["log.level"] && typeof e.message === "string" && e["span.id"]), "every line is a JSON object with time, level, message and span");
    assert(new Set(events.map((e) => e["trace.id"])).size === 1, "one trace for the run, the nested pipeline included");
    assert(events.every((e, i) => e.pipeliner.seq === i + 1), "numbered in the order of the file");
    assert(events[0].message === "PIPELINE SETUP" && !events.some((e) => e.message.startsWith("====")), "setup included, separators left out");
    assert(by("pipeline.start")[0].pipeliner.pipeline === "all" && by("pipeline.start")[0].pipeliner.input === "my text", "pipeline.start has the pipeline and the text");
    const starts = by("step.start").map((e) => e.pipeliner.step);
    assert(starts.join() === "slow,quick,skipped,nested,deep,sync,round,child", `step.start for every step (${starts.join()})`);
    assert(starts.every((id) => by("step.end", id).length === 1), "step.end for every step");
    const child = by("step.end", "child")[0];
    assert(child.pipeliner.step_path === "round:child" && child.pipeliner.step_type === "act" && child.pipeliner.iteration === 1, "path, type and round of a step in a loop");
    assert(child["event.outcome"] === "success" && Number.isInteger(child["event.duration"]) && child["event.duration"] >= 1e6 && child.pipeliner.output === "done child", "outcome, duration in nanoseconds and output");
    assert(by("step.end", "skipped")[0].pipeliner.status === "skipped", "skipped step");
    assert(by("loop.iteration")[0].pipeliner.iteration === 1 && by("loop.iteration")[0].pipeliner.step === "round", "loop round");
    const line = by("log", "quick").find((e) => e.message.startsWith("plain line"))!;
    assert(line.message === "plain line\nsecond line", "a debugLog of a plugin gets its source, on one line");
    const own = by("act.done", "quick")[0];
    assert(own.pipeliner.rows === 3 && own.pipeliner.seq > 0 && own["log.level"] === "debug" && !fs.readFileSync(log, "utf8").includes("structured"), "logEvent of a plugin writes only to the .jsonl");
    const slowLine = events.findIndex((e) => e.pipeliner.step === "slow" && e.message.startsWith("plain line"));
    assert(slowLine < events.indexOf(by("step.end", "quick")[0]) && by("step.start", "slow")[0].pipeliner.async === true, "lines of an async step are written while it runs");
    const deep = by("step.start", "deep")[0];
    const innerStart = by("pipeline.start")[1];
    assert(deep.pipeliner.pipeline === "inner" && deep.pipeliner.parent_span === innerStart["span.id"], "step of the nested pipeline belongs to it");
    assert(innerStart.pipeliner.parent_span === by("step.start", "nested")[0]["span.id"] && innerStart.pipeliner.step === undefined, "nested pipeline belongs to the step that ran it");
    assert(!fs.existsSync(path.join(dir, ".pi/logs/inner.jsonl")) && fs.existsSync(path.join(dir, ".pi/logs/inner.log")), "nested pipeline has its own .log, not its own .jsonl");
    assert(by("pipeline.end").pop()!["event.outcome"] === "success" && events.at(-1)["event.action"] === "pipeline.end", "ends with pipeline.end");
  }

  console.log("\nFailures");
  {
    pipeline("fails", [{ id: "bad", type: "act", do: "fail" }]);
    const { file } = await run("--debug fails");
    const [step, end] = parse(file).filter((e) => e["event.action"].endsWith(".end"));
    assert(step["event.outcome"] === "failure" && step["log.level"] === "error" && step["error.message"] === "it broke", "failed step has the reason");
    assert(end["event.action"] === "pipeline.end" && end["event.outcome"] === "failure" && end["error.message"].includes("it broke"), "failed pipeline has the reason");
    assert(parse(file).some((e) => e.message.startsWith("[ERROR]") && e["log.level"] === "error"), "[ERROR] line has the level error");

    pipeline("silent", [{ id: "bad", type: "act", do: "fail", reason: "" }]);
    const silent = parse((await run("--debug silent")).file).find((e) => e["event.action"] === "step.end")!;
    assert(silent["error.message"] === "failed", "failed step without a reason");

    pipeline("throws", [{ id: "bad", type: "act", do: "throw" }]);
    let thrown = "";
    try { await run("--debug throws"); } catch (error: any) { thrown = error.message; }
    const ends = parse(newest()).filter((e) => e["event.action"].endsWith(".end"));
    assert(thrown === "boom", "the error still reaches the caller");
    assert(ends.length === 2 && ends.every((e) => e.pipeliner.status === "crashed" && e["error.message"] === "boom"), "crashed step and pipeline have the error");
  }

  console.log("\nLoop in a loop, with a prompt summary");
  {
    (globalThis as any).__piMock = {
      replies: ["short", "short"],
      events: [1, 2].map((n) => [{ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: `sum it up ${n}` }, { type: "text", text: "short" }] } }]),
    };
    pipeline("rounds", [{ id: "o", type: "loop", max: 2, outputEscapeCondition: { late: "2" }, children: [
      { id: "i", type: "loop", max: 3, outputEscapeCondition: { c: "2" }, summary: {}, children: [{ id: "c", type: "act", do: "count" }] },
      { id: "bg", type: "act", async: true, ms: 20 },
      { id: "late", type: "act", do: "two" },
    ] }]);
    const { result, file } = await run("--debug rounds");
    const events = parse(file);
    const inner = events.filter((e) => e.pipeliner.step === "i");
    const rounds = inner.filter((e) => e["event.action"] === "loop.iteration").map((e) => e.pipeliner.iteration);
    assert(result.success && rounds.join() === "1,2", `inner loop rounds (${rounds.join()})`);
    const second = inner.findIndex((e) => e["event.action"] === "loop.iteration" && e.pipeliner.iteration === 2);
    const stopped = inner.findIndex((e) => /stopped: output escape/.test(e.message));
    assert(inner.slice(second, stopped + 1).every((e) => e.pipeliner.iteration === 2), "every line of a round has its number");
    assert(inner[0].pipeliner.iteration === 1 && inner.at(-1).pipeliner.iteration === 1 && inner.find((e) => / starting: /.test(e.message)).pipeliner.iteration === undefined, "start and end of the inner loop have the round of the outer one");
    assert(events.filter((e) => e.pipeliner.step === "c" && e["event.action"] === "step.end").map((e) => e.pipeliner.iteration).join() === "1,2", "steps have the round of their own loop");
    assert(events.filter((e) => e.pipeliner.step === "bg").every((e) => e.pipeliner.iteration === 1), "async step keeps its round");
    const thoughts = inner.filter((e) => e["event.action"] === "model.thinking");
    assert(thoughts.map((e) => e.message).join() === "sum it up 1,sum it up 2" && thoughts.every((e, n) => e.pipeliner.summary === true && e.pipeliner.iteration === n + 1), "thinking of the summary, with its round");
    delete (globalThis as any).__piMock;
  }

  console.log("\nPrompt step");
  {
    const long = "x".repeat(2000);
    const usage = { input: 5, output: 7, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } };
    (globalThis as any).__piMock = {
      replies: ["bad", "good"],
      events: [[
        { type: "tool_execution_start", toolName: "read", toolCallId: "t1", args: { path: long } },
        { type: "tool_execution_end", toolName: "read", toolCallId: "t1", result: { content: long }, isError: true, durationMs: 2 },
        { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "bad" } },
        { type: "message_end", message: { role: "assistant", provider: "p1", model: "m1", stopReason: "stop", usage, content: [{ type: "thinking", thinking: "let me think" }, { type: "text", text: "bad" }] } },
      ]],
    };
    pipeline("ask", [{ id: "q", type: "prompt", path: "ask.md", validator: "check.sh" }]);
    const { log, file } = await run("--debug ask");
    const events = parse(file).filter((e) => e.pipeliner.step === "q");
    const one = (action: string) => events.find((e) => e["event.action"] === action);
    assert(JSON.parse(one("tool.start").pipeliner.tool_input).path === long && one("tool.start").pipeliner.tool_call_id === "t1", "full tool input");
    assert(JSON.parse(one("tool.end").pipeliner.tool_output).content === long && one("tool.end")["event.outcome"] === "failure" && one("tool.end")["event.duration"] === 2e6, "full tool result, outcome and duration");
    assert(one("model.thinking").message === "let me think" && one("model.message").message === "bad", "thinking and text");
    const used = one("model.usage")?.pipeliner;
    assert(used?.model === "p1/m1" && used.tokens.input === 5 && used.tokens.output === 7 && used.cost_usd === 0.5, `tokens and cost as numbers (${JSON.stringify(used)})`);
    const checks = events.filter((e) => e["event.action"] === "validator.end").map((e) => e["event.outcome"]);
    assert(checks.join() === "failure,success", `validator results (${checks.join()})`);
    const text = fs.readFileSync(log, "utf8");
    assert(!text.includes(long) && !text.includes("let me think"), "the .log is still cut and without thinking");
    delete (globalThis as any).__piMock;
  }

  console.log("\nLogger calls");
  {
    const file = path.join(dir, "own", "a.log");
    await withDebugLogFile(file, async () => {
      debugLog("[WARN] careful");
      (debugLog as any)(undefined);
      debugLogSection("TITLE");
      const circular: any = {};
      circular.self = circular;
      logEvent("not writable", { circular });
      const unreadable = { get rows() { throw new Error("getter"); } };
      logEvent("not readable", unreadable);
      debugLog("only in the .log", unreadable);
      (logEvent as any)("no details", null);
      logEvent("with an error", { error: new Error("cause") });
      logEvent("after");
    });
    const events = parse(path.join(dir, "own", "a.jsonl"));
    assert(events.map((e) => e.message).join() === "[WARN] careful,undefined,TITLE,no details,with an error,after", "values that cannot be written do not stop the run");
    assert(events[4]["error.message"] === "cause", "an Error gives its message");
    assert(events[0]["log.level"] === "warn", "[WARN] line has the level warn");
    resetDebugLogger();
    debugLog("outside", { get rows() { throw new Error("getter"); } });
    (debugLog as any)(Object.create(null));
    const untitled = await executePipeline([{ id: "w", type: "wait" }] as any, "", undefined as any, {});
    assert(!untitled.failed, "a pipeline without a path still runs");
    logEvent("outside");
    assert(parse(path.join(dir, "own", "a.jsonl")).length === 6, "nothing is written outside a run");
  }

  console.log("\nWithout --debug");
  {
    const before = jsonFiles().length;
    pipeline("quiet", [{ id: "a", type: "act" }]);
    const { result } = await run("quiet");
    assert(result.success === true && jsonFiles().length === before, "no .jsonl");
  }
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
