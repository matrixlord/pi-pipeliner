import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { registerExecutor, isValidExecutor } from "../executor/registry.js";
import { registerBuiltinExecutors } from "../executor/builtin/index.js";
import { executeLoop } from "../executor/loop.js";
import { executeStep } from "../executor/executor.js";
import { UsageTracker } from "../executor/usage-tracker.js";
import { summarizeWithPrompt } from "../executor/builtin/prompt-summary.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-summary-"));
const validator = path.join(dir, "validate.sh");
fs.writeFileSync(validator, '#!/bin/bash\nif grep -q FINAL; then exit 0; fi\necho "use FINAL"\nexit 1\n');
fs.chmodSync(validator, 0o755);

const usage = new UsageTracker().startStep(false);
const calls: any = { summarize: [], replies: [], disposed: 0 };
let plan: Array<string | Error> = [];
let replyText = "FINAL reply";

const fakeSummarizer = {
  type: "fakesum",
  async execute() { return { stepId: "x", output: "", timestamp: Date.now() }; },
  async summarize(prompt: string, config: any, ctx: any) {
    calls.summarize.push({ prompt, config, ctx });
    const next = plan.shift() ?? "";
    if (next instanceof Error) throw next;
    return {
      output: next,
      reply: async (message: string) => { calls.replies.push(message); return replyText; },
      dispose: () => { calls.disposed++; },
    };
  },
};

registerBuiltinExecutors();
registerExecutor(fakeSummarizer, "global");

const reset = (steps: Array<string | Error>) => {
  calls.summarize = [];
  calls.replies = [];
  calls.disposed = 0;
  plan = steps;
};

const runLoop = async (summary: any, variables: Record<string, string> = {}) => {
  const loop: any = {
    id: "dev", type: "loop", max: 1, outputEscapeCondition: { worker: "DONE" },
    summary,
    children: [{ id: "worker", type: "fakesum" }],
  };
  const child = async (step: any) => ({ stepId: step.id, output: "worker output DONE", timestamp: Date.now() });
  const result = await executeLoop(loop, "/tmp/p.json", variables, { isDebug: false, model: "session-model" }, child as any, "dev");
  return { result, variables };
};

console.log("isValidExecutor: summary hooks");
{
  assert(isValidExecutor(fakeSummarizer), "executor with summarize accepted");
  assert(!isValidExecutor({ ...fakeSummarizer, summarize: "no" }), "non-function summarize rejected");
  assert(!isValidExecutor({ ...fakeSummarizer, validateSummaryConfig: 1 }), "non-function validateSummaryConfig rejected");
}

console.log("\nloop dispatches the summary to the executor named by summary.type");
{
  reset(["merged summary"]);
  const config = { type: "fakesum", model: "m1", wordLimit: 42 };
  const { result, variables } = await runLoop(config);
  assert(calls.summarize.length === 1, "summarize called once");
  const call = calls.summarize[0];
  assert(call.config === config, "whole summary config passed to the executor");
  assert(call.prompt.includes("### worker") && call.prompt.includes("worker output DONE"), "prompt holds child outputs");
  assert(call.prompt.includes("at most 42 words"), "wordLimit reaches the prompt");
  assert(call.ctx.loopId === "dev" && call.ctx.iteration === 1, "ctx carries loop id and iteration");
  assert(call.ctx.debugCtx.model === "session-model" && call.ctx.isDebug === false, "ctx carries debugCtx and isDebug");
  assert(typeof call.ctx.helpers.debugLog === "function", "ctx carries plugin helpers");
  assert(variables["dev:output"] === "Summary of iterations 1–1. Current iteration: 2.\n\nmerged summary", "summary stored with header");
  assert(result.summary === variables["dev:output"], "loop result carries the summary");
  assert(calls.disposed === 1, "session disposed");
}

console.log("\nsummary validator re-prompts through reply()");
{
  reset(["first draft"]);
  const { variables } = await runLoop({ type: "fakesum", validator });
  assert(calls.replies.length === 1 && calls.replies[0] === "use FINAL", "validator output sent through reply()");
  assert(variables["dev:output"].endsWith("FINAL reply"), "reply accepted by validator is stored");
  assert(calls.disposed === 1, "session disposed after validation");
}
{
  reset(["FINAL at once"]);
  const { variables } = await runLoop({ type: "fakesum", validator });
  assert(calls.replies.length === 0, "no reply when the first output passes");
  assert(variables["dev:output"].endsWith("FINAL at once"), "first output stored");
}
{
  const killed = path.join(dir, "killed.sh");
  fs.writeFileSync(killed, "echo wrong; kill -9 $$\n");
  reset(["draft"]);
  await runLoop({ type: "fakesum", validator: killed });
  assert(calls.replies.length === 9 && calls.replies[0] === "wrong", "every summary rejected when a signal kills the validator");
}
{
  const quiet = path.join(dir, "quiet.sh");
  fs.writeFileSync(quiet, "grep -q FINAL\n");
  reset(["draft"]);
  await runLoop({ type: "fakesum", validator: quiet });
  assert(calls.replies.length === 1 && calls.replies[0].includes("rejected"), "rejection sent through reply() when the validator prints nothing");
}

console.log("\nfailed summary attempts are retried by the core");
{
  reset([new Error("boom"), "after retry"]);
  const { variables } = await runLoop({ type: "fakesum" });
  assert(calls.summarize.length === 2, "summarize retried after a throw");
  assert(variables["dev:output"].endsWith("after retry"), "retried summary stored");
}
{
  reset(["", "", ""]);
  const { result, variables } = await runLoop({ type: "fakesum" }, { "dev:output": "kept" });
  assert(calls.summarize.length === 3, "3 attempts on empty output");
  assert(calls.disposed === 3, "every attempt disposed");
  assert(variables["dev:output"] === "kept", "variable unchanged after all attempts fail");
  assert(result.stoppedBecause === "output_escape_condition_met" && !result.failed, "failed summary does not fail the loop");
}

console.log("\nnested loop whose summary fails in a later outer round");
{
  const runNested = async (steps: Array<string | Error>, inner: any = {}, innerRounds = 1) => {
    reset(steps);
    const read: string[] = [];
    let works = 0;
    registerExecutor({
      type: "fakework",
      async execute(step: any, ctx: any) {
        if (step.id === "review") {
          read.push(ctx.variables["outer:inner:output"]);
          return { stepId: "review", output: read.length === 2 ? "APPROVED" : "AGAIN", timestamp: Date.now() };
        }
        works++;
        return { stepId: "work", output: works % innerRounds === 0 ? "DONE" : "MORE", timestamp: Date.now() };
      },
    } as any, "global");
    const loop: any = {
      id: "outer", type: "loop", max: 2, outputEscapeCondition: { review: "APPROVED" },
      children: [
        { id: "inner", type: "loop", max: 2, outputEscapeCondition: { work: "DONE" }, summary: { type: "fakesum" }, children: [{ id: "work", type: "fakework" }], ...inner },
        { id: "review", type: "fakework" },
      ],
    };
    await executeLoop(loop, "/tmp/p.json", {}, { isDebug: false }, executeStep as any, "outer");
    return read;
  };
  const first = "Summary of iterations 1–1. Current iteration: 2.\n\nSUM1";
  const boom = [new Error("boom"), new Error("boom"), new Error("boom")];

  let read = await runNested(["SUM1", ...boom]);
  assert(read[0] === first && read[1] === first, "previous summary kept when every attempt fails");

  read = await runNested(["SUM1", "SUM2"]);
  assert(read[1].endsWith("SUM2"), "new summary replaces the previous one");

  read = await runNested(["SUM1", "SUM2", ...boom, "SUM4"], {}, 2);
  assert(read[0].endsWith("SUM2") && read[1].endsWith("SUM4"), "summary after a failed round replaces the previous one");
  assert(calls.summarize[5].prompt.includes("SUM2"), "round after a failed summary continues from the previous one");

  read = await runNested(["SUM1", ...boom], { isolated: true });
  assert(read[1] === "", "isolated loop does not get the summary of its previous run back");

  read = await runNested(["SUM1"], { input: "{outer:review:output}", inputEscapeCondition: "AGAIN" });
  assert(read[0] === first && read[1] === "", "skipped loop still gives an empty text");
}

console.log("\nno summary object: no summary call");
{
  reset(["unused"]);
  const { variables } = await runLoop(undefined);
  assert(calls.summarize.length === 0, "summarize not called");
  assert(!("dev:output" in variables), "loop output not set");
}

console.log("\nbuilt-in prompt summarizer");
{
  const mock: any = { replies: ["pi summary", "pi reply"] };
  (globalThis as any).__piMock = mock;
  const registry = { find: (p: string, id: string) => ({ provider: p, id }), hasConfiguredAuth: () => true };
  const session = await summarizeWithPrompt("PROMPT", { model: "anthropic/claude-haiku", effort: "low" }, { debugCtx: { model: "default", modelRegistry: registry }, isDebug: false, loopId: "dev", iteration: 1, helpers: {}, usage });
  assert(session.output === "pi summary", "output is the streamed text");
  assert(mock.options.model.provider === "anthropic" && mock.options.model.id === "claude-haiku", "summary.model resolved through the model registry");
  assert(mock.options.thinkingLevel === "low", "summary.effort passed as thinkingLevel");
  assert(Array.isArray(mock.options.tools) && mock.options.tools.length === 0, "session has no tools");
  assert(mock.prompts[0] === "tool: No tools allowed\n\nPROMPT", "prompt sent with the no-tools line");
  assert(await session.reply("fix it") === "pi reply" && mock.prompts[1] === "fix it", "reply() continues the same session");
  session.dispose();
  assert(mock.disposed === 1, "dispose() disposes the session");

  mock.replies = ["x"];
  await summarizeWithPrompt("P", {}, { debugCtx: { model: "default" }, isDebug: false, loopId: "dev", iteration: 1, helpers: {}, usage });
  assert(mock.options.model === "default", "session model used when summary.model is absent");
  assert(!("thinkingLevel" in mock.options), "no thinkingLevel when summary.effort is absent");

  let error = "";
  try {
    await summarizeWithPrompt("P", { model: "x/y" }, { debugCtx: { modelRegistry: { find: () => undefined } }, isDebug: false, loopId: "dev", iteration: 1, helpers: {}, usage });
  } catch (e) { error = (e as Error).message; }
  assert(error === '"x/y" not found in model catalog', "unknown summary.model throws");
  delete (globalThis as any).__piMock;
}

console.log("\nloop with default type uses the built-in prompt summarizer");
{
  const mock: any = { replies: ["native summary"] };
  (globalThis as any).__piMock = mock;
  const { variables } = await runLoop({});
  assert(variables["dev:output"].endsWith("native summary"), "summary produced by the prompt executor");
  assert(mock.options.model === "session-model", "default type uses the session model");
  delete (globalThis as any).__piMock;
}

console.log("\nsummary validator text that looks like a command is sent to the model");
{
  const command = path.join(dir, "command.sh");
  fs.writeFileSync(command, 'grep -q FINAL || { echo "/deploy is wrong"; exit 1; }\n');
  let commands = 0;
  const mock: any = {
    replies: ["draft", "FINAL"],
    handled: (message: string, options: any) => options?.expandPromptTemplates !== false && message.startsWith("/deploy ") && ++commands > 0,
  };
  (globalThis as any).__piMock = mock;
  const { variables } = await runLoop({ validator: command });
  assert(commands === 0, `command not run (${commands})`);
  assert(mock.prompts.length === 2 && mock.prompts[1] === "/deploy is wrong", "validator text reaches the model");
  assert(variables["dev:output"]?.endsWith("FINAL") === true, "corrected summary stored");
  delete (globalThis as any).__piMock;
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
