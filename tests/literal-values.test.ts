// Tests that variable values holding dollar sequences or variable names reach prompts and loop inputs unchanged.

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

console.log("resolveVariablesInString: dollar sequences kept");
{
  assert(resolveVariablesInString("a {step:output} b", variables) === `a ${value} b`, "step output kept");
  assert(resolveVariablesInString("a {user:prompt} b", variables) === `a # Original user prompt\n${value} b`, "user prompt kept");
  assert(resolveVariablesInString("a {agents_md:prompt} b", variables, value) === `a ${value} b`, "AGENTS.md content kept");
}

console.log("\nresolveVariablesDetailed: dollar sequences kept");
{
  const { text } = resolveVariablesDetailed("a {step:output} b", variables);
  assert(text === `a <input source="step:output">\n${value}\n</input> b`, "step output kept");
}

console.log("\nexecuteLoop: dollar sequences in the loop input kept");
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

console.log("\nvariable names inside values kept, the real variables filled");
{
  const named = { "user:prompt": "docs for {a:output}", "a:output": "x {b:output}", "b:output": "BB" };
  const user = "# Original user prompt\ndocs for {a:output}";
  assert(resolveVariablesInString("{user:prompt} | {a:output}", named) === `${user} | x {b:output}`, "string: user prompt");
  assert(resolveVariablesInString("{a:output}{b:output}{a:output}", named) === "x {b:output}BBx {b:output}", "string: step output, repeated variable");
  assert(resolveVariablesInString("{agents_md:prompt}{new:line}{b:output}", named, "{new:line}{b:output}") === "{new:line}{b:output}\nBB", "string: AGENTS.md content");
  assert(resolveVariablesInString("{a:output} {bare} {none:output}{b:output}", named) === "x {b:output} {bare} BB", "string: bare braces kept, unknown variable empty");

  const { text, varDetails } = resolveVariablesDetailed("{user:prompt}\n{bare}{none:output}{new:line}{a:output}", named);
  const wrap = (source: string, content: string) => `<input source="${source}">\n${content}\n</input>`;
  assert(text === `${wrap("user:prompt", user)}\n{bare}\n${wrap("a:output", "x {b:output}")}`, "detailed: each value in its own block");
  assert(varDetails.map((v) => `${v.id}:${v.type}=${v.resolvedTo}`).join("|") === `user:prompt=${user}|none:output=|new:line=\n|a:output=x {b:output}`, "detailed: details in template order");

  const loop: any = {
    id: "loop",
    type: "loop",
    max: 1,
    input: "{user:prompt}|{bare}{none:output}{new:line}{a:output}",
    inputEscapeCondition: "docs for {a:output}|{bare}\nx {b:output}",
    children: [{ id: "worker", type: "prompt", path: "dummy.md" }],
  };
  let runs = 0;
  const executeChildStep = async () => {
    runs++;
    return { stepId: "worker", output: "", promptUsed: "", variableResolutions: [], timestamp: Date.now() };
  };
  await executeLoop(loop, "/tmp", { ...named }, { isDebug: false }, executeChildStep as any, "loop");
  assert(runs === 0, "loop input: each value as written");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
