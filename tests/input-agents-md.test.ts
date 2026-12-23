import * as fs from "fs";
import { registerExecutor } from "../executor/registry.js";
import { registerBuiltinExecutors } from "../executor/builtin/index.js";
import { executePipeline } from "../executor/executor.js";
import { assemblePrompt } from "../executor/prompt.js";
import { buildPluginHelpers } from "../executor/plugin-api.js";
import { parsePipeline, validatePipeline } from "../pipeline/parser.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const AGENTS = "# Rules\nMARKER $& $$\n";
const input = "a {agents_md:prompt} b";
const guard = { input, inputEscapeCondition: "MARKER" };

enterProjectWithPrompt("p.md");
registerBuiltinExecutors();
registerExecutor({
  type: "echo",
  resolve(step: any, ctx: any) { ctx.helpers.validateVariableRefs(step.input ?? "", step.id, ctx.errors, ctx.allScopedPaths); },
  async execute(step: any, ctx: any) { return ctx.helpers.checkInputEscape(step, ctx.variables) ?? { stepId: step.id, output: "ran", timestamp: 1 }; },
} as any, "local");

const run = async (step: any) => {
  const base = `${process.cwd()}/.pi/pipelines/p.json`;
  const { pipeline } = parsePipeline(JSON.stringify([step]));
  const validation = validatePipeline(pipeline!, base);
  if (!validation.success) throw new Error(validation.errors!.join("; "));
  return (await executePipeline(pipeline!, "", base, { isDebug: false, ui: { notify() {}, setStatus() {}, setWorkingMessage() {} } } as any)).steps[0] as any;
};
const prompt = (fields: any) => assemblePrompt({ id: "p", type: "prompt", path: "p.md", ...fields }, "", {}, false, { injectTools: false }) as any;
const loop = { id: "l", type: "loop", max: 1, outputEscapeCondition: { c: "ran" }, children: [{ id: "c", type: "echo" }], ...guard };
const { resolveInput, resolveVariables } = buildPluginHelpers();

console.log("without AGENTS.md {agents_md:prompt} in input is empty");
{
  assert(resolveInput(input, {}) === "a  b", "resolveInput");
  assert((await run({ id: "e", type: "echo", ...guard })).output === "ran", "plugin step runs");
  assert(!prompt(guard).escaped, "prompt step runs");
  assert((await run(loop)).stoppedBecause === "output_escape_condition_met", "loop runs");
}

console.log("\nwith AGENTS.md {agents_md:prompt} in input is its text");
{
  fs.writeFileSync("AGENTS.md", AGENTS);
  const resolved = `a ${AGENTS} b`;
  assert(resolveInput(input, {}) === resolved, "resolveInput");
  assert(resolveVariables(input, {}) === "a  b", "still empty outside input, append and prepend");

  const step = await run({ id: "e", type: "echo", ...guard });
  assert(step.escaped === true && step.inputResolutions[0].resolved === resolved, "plugin step skipped");

  const assembled = prompt(guard);
  assert(assembled.escaped === true && assembled.inputResolutions[0].resolved === resolved, "prompt step skipped");
  assert(!prompt({ ...guard, inputEscapeCondition: "ABSENT" }).escaped, "prompt step runs when AGENTS.md does not contain the condition");
  for (const field of ["append", "prepend"]) {
    assert(prompt({ [field]: "{agents_md:prompt}" }).promptUsed.includes(AGENTS), `${field} still gets the text`);
  }

  const stopped = await run(loop);
  assert(stopped.stoppedBecause === "input_escape_condition_met" && stopped.childrenResults[0]._inputSkippedMeta.resolvedInput === resolved, "loop stopped");
  assert((await run({ ...loop, inputEscapeCondition: "ABSENT" })).stoppedBecause === "output_escape_condition_met", "loop runs when AGENTS.md does not contain the condition");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
