// Tests that executeLoop actually returns the correct shape when max iterations are reached.
// Unlike loop-execution.test.ts (which inlines expressions), this test imports and calls
// executeLoop directly — so it catches variable name typos and structural bugs in the real code.
//
// Run with:
//   node --import ~/.pi/agent/extensions/pipeliner/tests/mocks/hooks.mjs \
//        --experimental-strip-types \
//        ~/.pi/agent/extensions/pipeliner/tests/loop-max-iterations.test.ts

import { executeLoop } from "../executor/loop.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// A child step that always returns a non-escape output
function makeChild(id: string) {
  return { id, type: "prompt" as const, path: "dummy.md" };
}

async function runLoop(max: number, outputEscapeCondition?: string) {
  const loop: any = {
    id: "test_loop",
    type: "loop",
    max,
    children: [makeChild("child_a")],
    ...(outputEscapeCondition ? { outputEscapeCondition } : {}),
  };

  const variables: Record<string, string> = {};
  const debugCtx = { isDebug: false };

  // Child executor: always returns output that does NOT match any escape condition
  const executeChildStep = async (_step: any, _base: string, _vars: any, _ctx: any, _scope: string, _crumb: string) => ({
    stepId: "child_a",
    output: "normal output",
    promptUsed: "",
    variableResolutions: [],
    timestamp: Date.now(),
  });

  return executeLoop(loop, "/tmp", variables, debugCtx, executeChildStep, "test_loop");
}

// ─── max_iterations_reached: result shape ─────────────────────────────────────

console.log("max_iterations_reached — result shape from real executeLoop");

{
  const result = await runLoop(2);

  assert(result.stoppedBecause === "max_iterations_reached", "stoppedBecause is max_iterations_reached");
  assert(result.failed === true, "failed is true");
  assert(typeof result.failReason === "string" && result.failReason.length > 0, "failReason is a non-empty string");
  assert(result.failReason!.includes("test_loop"), "failReason mentions the loop id");
  assert(result.failReason!.includes("2"), "failReason mentions the max iteration count");
  assert(typeof result.iterations === "number", "iterations field is a number (not undefined)");
  assert(result.iterations === 2, "iterations equals max (both iterations ran)");
  assert(Array.isArray(result.childrenResults), "childrenResults is an array");
}

// ─── max=1: single iteration exhausted ────────────────────────────────────────

console.log("\nmax=1 — single iteration exhausted");

{
  const result = await runLoop(1);

  assert(result.failed === true, "failed is true for max=1");
  assert(result.iterations === 1, "iterations is 1 when max=1");
  assert(result.stoppedBecause === "max_iterations_reached", "stoppedBecause correct for max=1");
}

// ─── escape condition met: does NOT fail ─────────────────────────────────────

console.log("\noutput escape condition met — does not fail");

{
  // Use a child that returns "DONE" and set escape condition keyed to that child
  const loop: any = {
    id: "escape_loop",
    type: "loop",
    max: 10,
    outputEscapeCondition: { "child_a": "DONE" },
    children: [{ id: "child_a", type: "prompt", path: "dummy.md" }],
  };

  const executeChildStep = async () => ({
    stepId: "child_a",
    output: "task is DONE",
    promptUsed: "",
    variableResolutions: [],
    timestamp: Date.now(),
  });

  const result = await executeLoop(loop, "/tmp", {}, { isDebug: false }, executeChildStep, "escape_loop");

  assert(result.stoppedBecause === "output_escape_condition_met", "stoppedBecause is output_escape_condition_met");
  assert(!result.failed, "failed is NOT set when escape condition is met");
  assert(result.iterations === 1, "stopped after first iteration");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
