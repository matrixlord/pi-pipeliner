import { registerExecutor, clearExecutors } from "../executor/registry.js";
import { registerBuiltinExecutors } from "../executor/builtin/index.js";
import { executeStep, executePipeline } from "../executor/executor.js";
import { parsePipeline, validatePipeline } from "../pipeline/parser.js";
import { generateReport } from "../reporter/report.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const seen: any = { executeCtx: null, validateCtx: null, resolveCtx: null };

const echo = {
  type: "echo",
  validate(step: any, ctx: any) {
    seen.validateCtx = ctx;
    if (typeof step.text !== "string") return `Echo step "${step.id}": text must be a string`;
    return null;
  },
  resolve(step: any, ctx: any) {
    seen.resolveCtx = ctx;
    ctx.helpers.validateVariableRefs(step.text, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.text === "BAD") ctx.errors.push(`Echo step "${step.id}": BAD text`);
  },
  async execute(step: any, ctx: any) {
    seen.executeCtx = ctx;
    const text = ctx.helpers.resolveVariables(step.text, ctx.variables);
    if (step.fail) return { stepId: step.id, output: text, failed: true, failReason: `echo ${step.id} failed`, timestamp: Date.now() };
    return { stepId: step.id, output: text, timestamp: Date.now() };
  },
  report(result: any) {
    return [`Echo Report: ${result.stepId}`, `  Text: ${result.output}`];
  },
};

registerBuiltinExecutors();
registerExecutor(echo, "global");

const debugCtx = () => ({ isDebug: false, ui: { notify() {}, setStatus() {}, setWorkingMessage() {} } });

console.log("plugin step types go through parse and validation");
{
  assert(parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "x" }])).success, "valid plugin step accepted");
  const bad = parsePipeline(JSON.stringify([{ id: "a", type: "echo" }]));
  assert(!bad.success && bad.error === 'Echo step "a": text must be a string', "plugin validate() error surfaced by parsePipeline");
  assert(seen.validateCtx.loopId === undefined && typeof seen.validateCtx.helpers.validateVariableRefs === "function", "validate() receives helpers and no loopId at top level");
  const inLoop = parsePipeline(JSON.stringify([{ id: "l", type: "loop", max: 1, outputEscapeCondition: { e: "x" }, children: [{ id: "e", type: "echo" }] }]));
  assert(!inLoop.success && inLoop.error === 'Echo step "e": text must be a string' && seen.validateCtx.loopId === "l", "validate() runs for loop children with loopId");
  const blank = parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "x", inputEscapeCondition: "  " }]));
  assert(!blank.success && blank.error!.includes("inputEscapeCondition cannot be empty"), "generic inputEscapeCondition check applies to plugin steps");
  const arrayInput = parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "x", input: ["y"] }]));
  assert(!arrayInput.success && arrayInput.error === 'echo step "a": input must be a string', "generic input check applies to plugin steps");
  const unknown = parsePipeline(JSON.stringify([{ id: "a", type: "nope" }]));
  assert(!unknown.success && unknown.error!.includes('Invalid type in step "a": nope'), "unknown type rejected");
  const dup = parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "x" }, { id: "a", type: "echo", text: "y" }]));
  assert(!dup.success && dup.error!.includes("Duplicate id"), "duplicate ids detected for plugin steps");
}

console.log("\nresolve() runs at validation time with variable checking");
{
  const ok = parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "hi {user:prompt}" }]));
  assert(validatePipeline(ok.pipeline!, "/x/p.json").success, "known variable ok");
  const unknownVar = parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "{ghost:output}" }]));
  const v1 = validatePipeline(unknownVar.pipeline!, "/x/p.json");
  assert(!v1.success && v1.errors![0].includes("ghost"), "unknown variable reference reported through helpers");
  const custom = parsePipeline(JSON.stringify([{ id: "a", type: "echo", text: "BAD" }]));
  const v2 = validatePipeline(custom.pipeline!, "/x/p.json");
  assert(!v2.success && v2.errors![0] === 'Echo step "a": BAD text', "errors pushed by resolve() reported");
  const nested = parsePipeline(JSON.stringify([{ id: "l", type: "loop", max: 1, outputEscapeCondition: { e: "x" }, children: [{ id: "e", type: "echo", text: "BAD" }] }]));
  const v3 = validatePipeline(nested.pipeline!, "/x/p.json");
  assert(!v3.success && seen.resolveCtx.loopId === "l", "resolve() runs for loop children with loopId");
  assert(typeof seen.resolveCtx.helpers.findPipelineFile === "function" && typeof seen.resolveCtx.helpers.parsePipeline === "function" && typeof seen.resolveCtx.helpers.validatePipeline === "function", "resolve() helpers offer findPipelineFile, parsePipeline and validatePipeline");
  const scoped = parsePipeline(JSON.stringify([{ id: "l", type: "loop", max: 1, outputEscapeCondition: { e: "x" }, children: [{ id: "e", type: "echo", text: "x" }] }, { id: "after", type: "echo", text: "{l:e:output}" }]));
  assert(validatePipeline(scoped.pipeline!, "/x/p.json").success, "scoped loop child variable resolvable from a plugin step");
}

console.log("\nexecuteStep dispatches to the executor");
{
  const vars: any = { "a:output": "AAA" };
  const result: any = await executeStep({ id: "e1", type: "echo", text: "got {a:output}" } as any, "/x/p.json", vars, debugCtx(), "scope", "bc");
  assert(result.output === "got AAA", "execute() ran with the shared variables");
  assert(result.stepType === "echo", "result is stamped with stepType");
  const c = seen.executeCtx;
  assert(c.basePath === "/x/p.json" && c.parentScope === "scope" && c.breadcrumb === "bc" && c.fullPath === "bc -> e1", "execute() context carries basePath, scope and breadcrumb");
  assert(typeof c.executeStep === "function" && typeof c.helpers.assemblePrompt === "function" && typeof c.helpers.runValidatorScript === "function" && typeof c.helpers.checkInputEscape === "function", "execute() context offers executeStep and helpers");
  assert(typeof c.helpers.executePipeline === "function" && typeof c.helpers.withDebugLogFile === "function", "execute() helpers offer executePipeline and withDebugLogFile");
  let threw = "";
  try { await executeStep({ id: "x", type: "unknown-type" } as any, "/x", {}, debugCtx()); } catch (e: any) { threw = e.message; }
  assert(threw === "Unknown step type: unknown-type", "unknown type throws in executeStep");
}

console.log("\nfailed flag stops the pipeline; outputs become variables");
{
  const parsed = parsePipeline(JSON.stringify([
    { id: "one", type: "echo", text: "first" },
    { id: "two", type: "echo", text: "second {one:output}", fail: true },
    { id: "three", type: "echo", text: "never" },
  ]));
  const result: any = await executePipeline(parsed.pipeline!, "", "/x/p.json", debugCtx());
  assert(result.failed === true && result.failReason === "echo two failed", "pipeline fails with the plugin's failReason");
  assert(result.steps.length === 2, "later steps are not executed");
  assert(result.steps[1].output === "second first", "earlier output visible to later plugin steps");
  const report = generateReport(result);
  assert(report.includes("*** PIPELINE FAILED ***") && report.includes("Echo Report: one") && report.includes("  Text: first"), "report uses the executor's report() lines");
}

console.log("\nplugin steps inside loops");
{
  const parsed = parsePipeline(JSON.stringify([
    { id: "l", type: "loop", max: 3, outputEscapeCondition: { e: "DONE" }, children: [{ id: "e", type: "echo", text: "DONE" }] },
  ]));
  const result: any = await executePipeline(parsed.pipeline!, "", "/x/p.json", debugCtx());
  assert(!result.failed && result.steps[0].iterations === 1 && result.steps[0].stoppedBecause === "output_escape_condition_met", "loop exits via outputEscapeCondition on a plugin child");
  const failing = parsePipeline(JSON.stringify([
    { id: "l", type: "loop", max: 3, outputEscapeCondition: { e: "DONE" }, children: [{ id: "e", type: "echo", text: "x", fail: true }] },
  ]));
  const r2: any = await executePipeline(failing.pipeline!, "", "/x/p.json", debugCtx());
  assert(r2.failed === true && r2.steps[0].stoppedBecause === "child_step_failed", "failed plugin child stops the loop and pipeline");
}

console.log("\ncheckInputEscape matches the resolved input");
{
  registerExecutor({ type: "guarded", async execute(step: any, ctx: any) { return ctx.helpers.checkInputEscape(step, ctx.variables) ?? { stepId: step.id, output: "ran", timestamp: 1 }; } } as any, "local");
  const guarded = async (inputEscapeCondition: string) => {
    const parsed = parsePipeline(JSON.stringify([{ id: "g", type: "guarded", input: "a{new:line}b", inputEscapeCondition }]));
    return (await executePipeline(parsed.pipeline!, "", "/x/p.json", debugCtx())).steps[0] as any;
  };
  const skipped = await guarded("a\nb");
  assert(skipped.escaped === true && skipped.output === "" && skipped.inputResolutions[0].resolved === "a\nb", "step skipped when the resolved input contains the condition");
  assert((await guarded("{new:line}")).output === "ran", "step runs when only the unresolved input contains it");
}

console.log("\nreport falls back to a generic block for plugin types without report()");
{
  registerExecutor({ type: "quiet", async execute(step: any) { return { stepId: step.id, command: "run", exitCode: 0, output: "abc", timestamp: 1 }; } } as any, "local");
  const parsed = parsePipeline(JSON.stringify([{ id: "q", type: "quiet" }]));
  const result: any = await executePipeline(parsed.pipeline!, "", "/x/p.json", debugCtx());
  const report = generateReport(result);
  assert(report.includes("quiet Step: q") && report.includes("Output length: 3 characters"), "generic report block");
}

console.log("\nbuilt-ins run through the registry");
{
  const parsed = parsePipeline(JSON.stringify([{ id: "w", type: "wait" }]));
  const result: any = await executePipeline(parsed.pipeline!, "", "/x/p.json", debugCtx());
  assert(result.steps[0].noOutput === true && result.steps[0].stepType === "wait", "wait step runs through the registry");
}

console.log("\nplugin summary hooks are used by loop validation");
{
  let summaryCtx: any = null;
  registerExecutor({
    ...echo,
    type: "echosum",
    validateSummaryConfig(config: any, ctx: any) {
      summaryCtx = ctx;
      return config.model === "bad" ? `Loop step "${ctx.loopId}": summary.model bad` : null;
    },
    async summarize() { return { output: "", reply: async () => "", dispose() {} }; },
  }, "global");
  const loop = (summary: any) => parsePipeline(JSON.stringify([{ id: "l", type: "loop", max: 1, outputEscapeCondition: { e: "x" }, summary, children: [{ id: "e", type: "echo", text: "x" }] }]));
  assert(loop({ type: "echosum", model: "ok" }).success, "plugin summary type accepted");
  assert(summaryCtx.loopId === "l" && typeof summaryCtx.helpers.resolvePromptPath === "function", "validateSummaryConfig receives loopId and helpers");
  const bad = loop({ type: "echosum", model: "bad" });
  assert(!bad.success && bad.error === 'Loop step "l": summary.model bad', "validateSummaryConfig error surfaced by parsePipeline");
  const noHook = loop({ type: "echo" });
  assert(!noHook.success && noHook.error!.includes('summary.type "echo" has no executor that supports summaries'), "plugin without summarize rejected as summary type");
}

clearExecutors();
registerBuiltinExecutors();
console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
