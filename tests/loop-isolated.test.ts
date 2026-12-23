// Tests that an isolated loop clears the variables stored under its scope when it starts,
// so a loop nested in another loop never sees outputs or a summary from its previous run.

import { executeLoop } from "../executor/loop.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

function staleVariables(): Record<string, string> {
  return {
    "outer:inner:worker:output": "previous worker",
    "outer:inner:output": "previous summary",
    "outer:inner:deeper:step:output": "previous deeper",
    "outer:inner_other:worker:output": "sibling",
    "outer:first_step:output": "item 2",
    "user:prompt": "prompt",
  };
}

async function runInner(isolated: boolean | undefined, variables: Record<string, string>) {
  const loop: any = {
    id: "inner",
    type: "loop",
    max: 2,
    outputEscapeCondition: { worker: "DONE" },
    children: [{ id: "worker", type: "prompt", path: "dummy.md" }],
    ...(isolated === undefined ? {} : { isolated }),
  };
  const seen: Array<string | undefined> = [];
  const executeChildStep = async (_step: any, _base: string, vars: any) => {
    seen.push(vars["outer:inner:worker:output"]);
    return { stepId: "worker", output: seen.length === 2 ? "DONE" : "first", promptUsed: "", variableResolutions: [], timestamp: Date.now() };
  };
  const result = await executeLoop(loop, "/tmp", variables, { isDebug: false }, executeChildStep, "outer:inner");
  return { result, seen };
}

console.log("isolated: true — clears variables under the loop scope on start");

{
  const variables = staleVariables();
  const { result, seen } = await runInner(true, variables);

  assert(result.stoppedBecause === "output_escape_condition_met", "loop exits on its escape condition");
  assert(seen[0] === undefined, "first iteration does not see the previous run's child output");
  assert(seen[1] === "first", "second iteration sees its own first iteration's output");
  assert(variables["outer:inner:worker:output"] === "DONE", "child output stays readable after the loop ends");
  assert(!("outer:inner:output" in variables), "previous summary cleared");
  assert(!("outer:inner:deeper:step:output" in variables), "nested descendant output cleared");
  assert(variables["outer:inner_other:worker:output"] === "sibling", "sibling scope sharing the id prefix kept");
  assert(variables["outer:first_step:output"] === "item 2", "parent scope variable kept");
  assert(variables["user:prompt"] === "prompt", "global variable kept");
}

console.log("\nisolated absent or false — keeps variables from the previous run");

for (const isolated of [undefined, false]) {
  const variables = staleVariables();
  const { seen } = await runInner(isolated, variables);

  assert(seen[0] === "previous worker", `isolated ${isolated}: first iteration sees the previous run's child output`);
  assert(variables["outer:inner:output"] === "previous summary", `isolated ${isolated}: previous summary kept`);
  assert(variables["outer:inner:deeper:step:output"] === "previous deeper", `isolated ${isolated}: nested descendant output kept`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
