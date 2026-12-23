// Tests that variable values holding dollar sequences reach prompts and loop inputs unchanged.

import { resolveVariablesDetailed, resolveVariablesInString } from "../executor/prompt.js";
import { executeLoop } from "../executor/loop.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const value = "$$5 $& $` $'";
const variables = { "step:output": value, "user:prompt": value };

console.log("resolveVariablesInString — dollar sequences kept");
{
  assert(resolveVariablesInString("a {step:output} b", variables) === `a ${value} b`, "step output kept");
  assert(resolveVariablesInString("a {user:prompt} b", variables) === `a # Original user prompt\n${value} b`, "user prompt kept");
  assert(resolveVariablesInString("a {agents_md:prompt} b", variables, value) === `a ${value} b`, "AGENTS.md content kept");
}

console.log("\nresolveVariablesDetailed — dollar sequences kept");
{
  const { text } = resolveVariablesDetailed("a {step:output} b", variables);
  assert(text === `a <input source="step:output">\n${value}\n</input> b`, "step output kept");
}

console.log("\nexecuteLoop — dollar sequences in the loop input kept");
{
  const loop: any = {
    id: "loop",
    type: "loop",
    max: 1,
    input: "a {step:output} b",
    inputEscapeCondition: `a ${value} b`,
    children: [{ id: "worker", type: "prompt", path: "dummy.md" }],
  };
  let runs = 0;
  const executeChildStep = async () => {
    runs++;
    return { stepId: "worker", output: "", promptUsed: "", variableResolutions: [], timestamp: Date.now() };
  };
  await executeLoop(loop, "/tmp", { ...variables }, { isDebug: false }, executeChildStep as any, "loop");
  assert(runs === 0, "escape condition matches the input as written");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
