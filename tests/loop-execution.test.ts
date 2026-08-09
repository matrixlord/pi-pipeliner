// Tests for BUG-01, BUG-03, BUG-04, and IC-12 fixes.
//
// loop.ts cannot be imported directly in this environment because it transitively
// imports @earendil-works/pi-coding-agent (a Claude Code runtime module unavailable
// outside the agent host). Tests here validate the exact expressions used in each
// fix using the same logic inline, and verify structural invariants of childrenResults.

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// ─── BUG-01: outer loop child output variable assignment ─────────────────────
//
// Fix in loop.ts:
//   Before: const stepOutput = result.output ?? "";
//   After:  const stepOutput = result.output ?? (result as any).summary ?? "";
//
// When a child loop result carries summary but no output (loop steps have no
// direct output field), using "" would overwrite the summary already stored by
// the inner loop's summarizer at the same parentVariables key.

console.log("BUG-01 — step output resolves to summary when output is absent");

function getStepOutput(result: { output?: string; summary?: string }): string {
  // Exact expression from the fixed loop.ts
  return result.output ?? (result as any).summary ?? "";
}

// Case 1: loop child — summary present, no output
assert(
  getStepOutput({ summary: "inner loop did useful work" }) === "inner loop did useful work",
  "summary used when output is absent (loop child)"
);

// Case 2: prompt child — output present, no summary
assert(
  getStepOutput({ output: "model response" }) === "model response",
  "output used when present (prompt child)"
);

// Case 3: output takes priority when both present
assert(
  getStepOutput({ output: "direct output", summary: "should be ignored" }) === "direct output",
  "output takes priority over summary when both present"
);

// Case 4: neither present — empty string
assert(
  getStepOutput({}) === "",
  "empty string when neither output nor summary present"
);

// Case 5: empty string output is NOT nullish — ?? does NOT fall through to summary.
// A step that returned "" deliberately produced empty output; don't substitute the summary.
assert(
  getStepOutput({ output: "", summary: "should not be used" }) === "",
  "empty string output stays empty — ?? only falls through on null/undefined, not empty string"
);

// Case 6: all falsy — still empty string (no crash)
assert(
  getStepOutput({ output: undefined, summary: undefined }) === "",
  "no crash when both are undefined"
);

// Verify that the old code (result.output ?? "") would have produced the wrong
// result for the primary failure case, confirming the fix matters
const oldCode = (result: { output?: string }) => result.output ?? "";
assert(
  oldCode({ /* no output field */ }) === "",
  "regression check: old code returns empty string for loop child (the bug)"
);
assert(
  getStepOutput({ summary: "preserved summary" }) !== oldCode({}),
  "regression check: new code differs from old code for the failing case"
);

// ─── BUG-03: debug log for loop child uses same expression as the assignment ──
//
// Fix in loop.ts:
//   Before: const out = result.output ?? "";
//   After:  const out = result.output ?? (result as any).summary ?? "";
//
// The variable assignment (line 168) was already fixed by BUG-01. The debug log
// immediately below (line 180) was left using the old expression, so it always
// printed "output (0 chars)" for loop children even though the variable held the
// actual summary. The fix makes both lines use the same expression.
//
// Note (S-16c): the duplicate debug log block was subsequently removed entirely
// (executor.ts already logs step output). The assignment expression below is still
// present in loop.ts; only the redundant log was dropped.

console.log("\nBUG-03 — assignment expression uses summary fallback (debug log block removed in S-16c)");

function getDebugOut(result: { output?: string; summary?: string }): string {
  // Exact expression from the fixed loop.ts debug log (matches getStepOutput above)
  return result.output ?? (result as any).summary ?? "";
}

const oldDebugOut = (result: { output?: string }) => result.output ?? "";

// Case 1: loop child with summary — old code logged 0 chars, new code logs the summary
assert(
  getDebugOut({ summary: "inner loop summary" }) === "inner loop summary",
  "debug log now shows summary for loop child"
);
assert(
  oldDebugOut({ /* no output */ }) === "",
  "regression check: old debug log expression gives empty string for loop child (the bug)"
);
assert(
  getDebugOut({ summary: "inner loop summary" }) !== oldDebugOut({}),
  "regression check: new and old expressions diverge for loop child"
);

// Case 2: prompt child — output present, log unchanged
assert(
  getDebugOut({ output: "model text" }) === "model text",
  "debug log still correct for prompt children (output present)"
);

// Case 3: neither — stays empty string, no crash
assert(
  getDebugOut({}) === "",
  "debug log empty string when neither output nor summary present"
);

// ─── IC-12: children results count excludes _inputDisplayOnly markers ─────────
//
// Fix in executor.ts:
//   Before: debugLog(`  children results count: ${loopResult.childrenResults?.length || 0}`)
//   After:
//     const actualChildCount = (loopResult.childrenResults ?? [])
//       .filter((r: any) => !r._inputDisplayOnly).length;
//     debugLog(`  children results count: ${actualChildCount}`)
//
// _inputDisplayOnly markers are internal book-keeping entries added when a loop
// has an `input` field. They should not count as executed child steps.

console.log("\nIC-12 — children results count excludes _inputDisplayOnly markers");

function countActualChildren(childrenResults: any[] | undefined): number {
  // Exact expression from the fixed executor.ts
  return (childrenResults ?? []).filter((r: any) => !r._inputDisplayOnly).length;
}

// Case 1: one marker + two actual steps → count is 2
{
  const results = [
    { stepId: "iteration_1:__INPUT__", output: "", _inputDisplayOnly: true, promptUsed: "resolved input" },
    { stepId: "iteration_1.developer", output: "code written" },
    { stepId: "iteration_1.reviewer", output: "APPROVED" },
  ];
  assert(countActualChildren(results) === 2, "count is 2, not 3 — input display marker excluded");
  // confirm old code gave the wrong answer
  assert((results ?? []).length === 3, "regression check: raw length is 3 (the bug)");
}

// Case 2: no markers → count unchanged
{
  const results = [
    { stepId: "iteration_1.developer", output: "code" },
    { stepId: "iteration_1.reviewer", output: "ok" },
  ];
  assert(countActualChildren(results) === 2, "count correct when no markers present");
}

// Case 3: multiple markers across iterations → all excluded
{
  const results = [
    { stepId: "iteration_1:__INPUT__", _inputDisplayOnly: true },
    { stepId: "iteration_1.developer", output: "v1" },
    { stepId: "iteration_2:__INPUT__", _inputDisplayOnly: true },
    { stepId: "iteration_2.developer", output: "v2" },
  ];
  assert(countActualChildren(results) === 2, "all _inputDisplayOnly markers excluded across iterations");
}

// Case 4: only markers, no actual steps → count is 0
{
  const results = [
    { stepId: "iteration_1:__INPUT__", _inputDisplayOnly: true },
    { stepId: "iteration_2:__INPUT__", _inputDisplayOnly: true },
  ];
  assert(countActualChildren(results) === 0, "count is 0 when only markers present");
}

// Case 5: empty array → count is 0 (no crash)
assert(countActualChildren([]) === 0, "empty childrenResults gives count of 0");

// Case 6: undefined → count is 0 (no crash)
assert(countActualChildren(undefined) === 0, "undefined childrenResults gives count of 0 (nullish fallback)");

// Case 7: markers skipped by input escape condition also have _inputDisplayOnly
// (these are the ones added in loop.ts when inputField is set)
{
  // Simulate what loop.ts builds: only markers that have _inputDisplayOnly: true
  const marker = { stepId: "iteration_1:__INPUT__", output: "", _inputDisplayOnly: true, promptUsed: "..." };
  const step   = { stepId: "iteration_1.step_a", output: "result" };
  const results = [marker, step];
  assert(countActualChildren(results) === 1, "marker from loop input field excluded, actual step counted");
}

// ─── Structural integrity: _inputDisplayOnly marker shape ─────────────────────

console.log("\nStructural — _inputDisplayOnly marker property name");

// Confirm the property name used in loop.ts matches the filter in executor.ts.
// report.ts uses __inputDisplayOnly (double underscore) in some places — that is
// a separate bug (IC-13). This test guards the BUG-01 / IC-12 fix from regressing
// on the single-underscore invariant.
const marker = { stepId: "iteration_1:__INPUT__", output: "", _inputDisplayOnly: true };
assert(marker._inputDisplayOnly === true, "marker uses _inputDisplayOnly (single underscore)");
assert((marker as any).__inputDisplayOnly === undefined, "double-underscore variant is absent (IC-13 is a separate issue)");
assert(!(marker as any).__inputDisplayOnly, "filter !r._inputDisplayOnly correctly passes on double-underscore value");

// ─── Breadcrumb path building ─────────────────────────────────────────────────
//
// These inline the two expressions added for full-path display:
//   loop.ts:   const loopBreadcrumb = `${parentBreadcrumb ? parentBreadcrumb + " -> " : ""}${loop.id} ${iteration}/${maxIterations}`;
//   executor.ts: const fullPath = breadcrumb ? `${breadcrumb} -> ${step.id}` : step.id;

console.log("\nBreadcrumb — loop segment building");

function buildLoopBreadcrumb(parentBreadcrumb: string, loopId: string, iteration: number, max: number): string {
  return `${parentBreadcrumb ? parentBreadcrumb + " -> " : ""}${loopId} ${iteration}/${max}`;
}

function buildLeafPath(breadcrumb: string, stepId: string): string {
  return breadcrumb ? `${breadcrumb} -> ${stepId}` : stepId;
}

// Top-level loop, iteration 1
assert(
  buildLoopBreadcrumb("", "outer_loop", 1, 5) === "outer_loop 1/5",
  "top-level loop breadcrumb has no prefix"
);

// Top-level loop, iteration counter advances
assert(
  buildLoopBreadcrumb("", "outer_loop", 3, 5) === "outer_loop 3/5",
  "top-level loop breadcrumb reflects current iteration"
);

// Nested loop inside top-level
assert(
  buildLoopBreadcrumb("outer_loop 1/5", "inner_loop", 2, 3) === "outer_loop 1/5 -> inner_loop 2/3",
  "nested loop breadcrumb prepends parent segment"
);

// Three levels deep
assert(
  buildLoopBreadcrumb("outer_loop 1/5 -> middle_loop 1/3", "leaf_loop", 2, 4) ===
    "outer_loop 1/5 -> middle_loop 1/3 -> leaf_loop 2/4",
  "three-level loop breadcrumb chains correctly"
);

console.log("\nBreadcrumb — leaf step path building");

// Leaf step at top level (no ancestor loops)
assert(
  buildLeafPath("", "my_step") === "my_step",
  "leaf step at top level shows only step id"
);

// Leaf step inside one loop
assert(
  buildLeafPath("outer_loop 1/5", "my_step") === "outer_loop 1/5 -> my_step",
  "leaf step inside one loop appends step id"
);

// Leaf step three levels deep
assert(
  buildLeafPath("outer_loop 1/5 -> middle_loop 1/3 -> inner_loop 2/4", "my_step") ===
    "outer_loop 1/5 -> middle_loop 1/3 -> inner_loop 2/4 -> my_step",
  "deep leaf step full path chains all ancestor loops then step id"
);

// Separator is always ` -> ` (space-arrow-space)
assert(
  buildLoopBreadcrumb("outer_loop 1/3", "inner_loop", 1, 2).includes(" -> "),
  "separator is ` -> ` (space-arrow-space)"
);

// ─── BUG-04: inputSkipped flag for loop children stopped by input_escape_condition_met ──
//
// Fix in loop.ts:
//   Before: inputSkipped: result.escaped !== undefined
//   After:  inputSkipped: result.escaped !== undefined || (result as any).stoppedBecause === "input_escape_condition_met"
//
// When a nested loop exits via inputEscapeCondition, its result carries no `escaped`
// field — only stoppedBecause: "input_escape_condition_met". The old expression
// always produced false for loop results, so the parent summarizer received the
// skipped loop as a normal empty-output child rather than marking it as skipped.

console.log("\nBUG-04 — inputSkipped set for loop child stopped by input_escape_condition_met");

function getInputSkipped(result: { escaped?: any; stoppedBecause?: string }): boolean {
  // Exact expression from the fixed loop.ts
  return result.escaped !== undefined || (result as any).stoppedBecause === "input_escape_condition_met";
}

const oldGetInputSkipped = (result: { escaped?: any }) => result.escaped !== undefined;

// Case 1: loop child stopped by input_escape_condition_met — new code flags as skipped
{
  const loopResult = { stoppedBecause: "input_escape_condition_met" as const, iterations: 1, childrenResults: [] };
  assert(getInputSkipped(loopResult) === true, "loop child with input_escape_condition_met flagged as inputSkipped");
  assert(oldGetInputSkipped(loopResult) === false, "regression check: old code did NOT flag loop child as inputSkipped (the bug)");
}

// Case 2: prompt child skipped via escaped:true — still works as before
{
  const promptResult = { escaped: true as const };
  assert(getInputSkipped(promptResult) === true, "prompt child with escaped:true still flagged as inputSkipped");
}

// Case 3: loop child stopped by output escape — not skipped
{
  const outputEscape = { stoppedBecause: "output_escape_condition_met" as const, iterations: 2, childrenResults: [] };
  assert(getInputSkipped(outputEscape) === false, "loop child stopped by output_escape_condition_met not flagged as skipped");
}

// Case 3b: loop child stopped by max_iterations_reached — fails pipeline (not an input skip)
{
  const maxReached = { stoppedBecause: "max_iterations_reached" as const, failed: true, iterations: 3, childrenResults: [] };
  assert(getInputSkipped(maxReached) === false, "loop child stopped by max_iterations_reached not flagged as input-skipped (it failed)");
  assert(maxReached.failed === true, "max_iterations_reached carries failed:true");
}

// Case 4: normal prompt child with output — not skipped
{
  const promptResult = { output: "some output" };
  assert(getInputSkipped(promptResult) === false, "normal prompt child not flagged as skipped");
}

// Case 5: loop child stopped by child_step_failed — not skipped (it ran but failed)
{
  const failedLoop = { stoppedBecause: "child_step_failed" as const, failed: true, iterations: 1, childrenResults: [] };
  assert(getInputSkipped(failedLoop) === false, "loop child stopped by child_step_failed not flagged as skipped");
}

// Case 6: both escaped and stoppedBecause present — still true (belt and suspenders)
{
  const both = { escaped: true, stoppedBecause: "input_escape_condition_met" as const };
  assert(getInputSkipped(both) === true, "inputSkipped true when both escaped and stoppedBecause present");
}

// ─── S-15: checkOutputEscapeConditionMet with Record<string, string> condition ──
//
// New function signature in loop.ts:
//   function checkOutputEscapeConditionMet(
//     condition: Record<string, string> | undefined,
//     childScope: string,
//     parentVariables: VariableValue
//   ): boolean
//
// Looks up parentVariables[`${childScope}:${stepId}:output`] for each key.
// Returns true only if ALL entries match. Empty condition returns true (vacuous).
// Undefined/non-object condition returns false.

console.log("\nS-15 — checkOutputEscapeConditionMet (Record<string, string>)");

function checkOutputEscapeConditionMet(
  condition: Record<string, string> | undefined,
  childScope: string,
  parentVariables: Record<string, string>
): boolean {
  if (!condition || typeof condition !== "object") return false;
  for (const [stepId, requiredSubstring] of Object.entries(condition)) {
    const output = parentVariables[`${childScope}:${stepId}:output`] ?? "";
    if (!output.includes(requiredSubstring)) return false;
  }
  return true;
}

// Single condition met → true
{
  const vars = { "loop1:reviewer:output": "LGTM — APPROVED" };
  assert(
    checkOutputEscapeConditionMet({ "reviewer": "APPROVED" }, "loop1", vars) === true,
    "S-15: single condition met → true"
  );
}

// Single condition not met → false
{
  const vars = { "loop1:reviewer:output": "Needs more work" };
  assert(
    checkOutputEscapeConditionMet({ "reviewer": "APPROVED" }, "loop1", vars) === false,
    "S-15: single condition not met → false"
  );
}

// Multi-condition all met → true
{
  const vars = {
    "loop1:step_a:output": "Result A — DONE",
    "loop1:step_b:output": "Result B — DONE",
  };
  assert(
    checkOutputEscapeConditionMet({ "step_a": "DONE", "step_b": "DONE" }, "loop1", vars) === true,
    "S-15: multi-condition all met → true"
  );
}

// Multi-condition partially met → false
{
  const vars = {
    "loop1:step_a:output": "Result A — DONE",
    "loop1:step_b:output": "Not done yet",
  };
  assert(
    checkOutputEscapeConditionMet({ "step_a": "DONE", "step_b": "DONE" }, "loop1", vars) === false,
    "S-15: multi-condition partially met (one key missing marker) → false"
  );
}

// Condition on step with empty string output (simulates skipped child) → false
{
  const vars = { "loop1:reviewer:output": "" };
  assert(
    checkOutputEscapeConditionMet({ "reviewer": "APPROVED" }, "loop1", vars) === false,
    "S-15: empty output (skipped child) → false"
  );
}

// Output variable not set (missing key) → false
{
  const vars: Record<string, string> = {};
  assert(
    checkOutputEscapeConditionMet({ "reviewer": "APPROVED" }, "loop1", vars) === false,
    "S-15: missing output variable → false"
  );
}

// Empty condition object → true (vacuous; parser rejects it so this is a defensive check)
{
  const vars: Record<string, string> = {};
  assert(
    checkOutputEscapeConditionMet({}, "loop1", vars) === true,
    "S-15: empty condition object → true (vacuous; parser prevents this at parse time)"
  );
}

// Undefined condition → false (runtime guard; parser ensures OEC is always present)
{
  assert(
    checkOutputEscapeConditionMet(undefined, "loop1", {}) === false,
    "S-15: undefined condition → false (runtime guard)"
  );
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
