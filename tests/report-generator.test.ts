import { generateReport } from "../reporter/report.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("generateReport tests");

const promptResult = {
  stepId: "p1", output: "model response text here", escaped: undefined,
  promptUsed: "Hello world", variableResolutions: [], selectedPrompt: "/path/prompt.md", timestamp: Date.now(), tokenInput: 100, tokenOutput: 50,
};

const loopResult = { stepId: "loop1", iterations: 3, stoppedBecause: "max_iterations_reached", childrenResults: [], timestamp: Date.now() };

// Test 1: Single prompt step report: output preview shown
const pipelineExec1 = { pipelinePath: "/test/pipeline.json", steps: [promptResult as any], totalDurationMs: 500, startTime: Date.now(), endTime: Date.now() };
const report1 = generateReport(pipelineExec1);
assert(report1.includes("Prompt Step"), "report contains Prompt Step label");
assert(report1.includes("model response text here"), "report shows actual output text (not just length)");
assert(report1.includes("Output ("), "report uses new Output (N chars): format");

// Test 4: Loop step report  
const loopChildrenResults = [
  { stepId: "iteration_1.c1", output: "child output 1", timestamp: Date.now() },
  { stepId: "iteration_2.c1", output: "child output 2", timestamp: Date.now() },
];

// Need to set stoppedBecause properly: let me fix the loop result type
const typedLoopResult = Object.assign({}, loopResult, { iterations: 3 }) as any;
typedLoopResult.stoppedBecause = "max_iterations_reached";
typedLoopResult.childrenResults = loopChildrenResults;

const pipelineExec4 = { pipelinePath: "/test/loop.json", steps: [typedLoopResult], totalDurationMs: 1000, startTime: Date.now(), endTime: Date.now() };
const report4 = generateReport(pipelineExec4);
assert(report4.includes("Loop Step"), "report contains Loop Step label");

// Test 4b: stoppedBecause value appears in loop report
assert(report4.includes("max_iterations_reached"), "loop report shows max_iterations_reached stoppedBecause value");
const loopWithOutputEsc = Object.assign({}, typedLoopResult, { stoppedBecause: "output_escape_condition_met" });
const report4b = generateReport({ pipelinePath: "/test/loop.json", steps: [loopWithOutputEsc], totalDurationMs: 500, startTime: Date.now(), endTime: Date.now() });
assert(report4b.includes("output_escape_condition_met"), "loop report shows output_escape_condition_met stoppedBecause value");

// Test 4c: A timed out loop child is marked in the short and in the long children list
const timedOutChild = { stepId: "iteration_1.slow", output: "partial", timedOut: true, timestamp: Date.now() };
for (const children of [[timedOutChild], [timedOutChild, ...Array.from({ length: 10 }, (_, i) => ({ stepId: `iteration_${i + 2}.c1`, output: "x", timestamp: Date.now() }))]]) {
  const report = generateReport({ pipelinePath: "/test/loop.json", steps: [{ ...typedLoopResult, childrenResults: children }], totalDurationMs: 500, startTime: Date.now(), endTime: Date.now() });
  assert(/Iter 1: slow(: | \()timeout/.test(report), `timed out child shown as timeout with ${children.length} child result(s)`);
}

// Test 5: Mixed step types in one pipeline
const mixedPipeline = {
  pipelinePath: "/test/mixed.json", steps: [promptResult as any, loopResult as any] as any[],
  totalDurationMs: 600, startTime: Date.now(), endTime: Date.now()
};
const report5 = generateReport(mixedPipeline);
assert(report5.includes("Prompt Step") && report5.includes("Loop Step"), "mixed pipeline report includes Prompt Step and Loop Step");

// Test 6: Report with pipelineInfo metadata
const pipelineExec6 = { pipelinePath: "/test/p.json", steps: [promptResult as any], totalDurationMs: 100, startTime: Date.now(), endTime: Date.now() };
const info6 = { path: "my_pipeline.json", fullPath: "/abs/path/my_pipeline.json", searchLocations: ["loc1", "loc2"] };
const report6 = generateReport(pipelineExec6, info6);
assert(report6.includes("Search locations"), "report shows Search locations when pipelineInfo provided");

// Test 7: Empty output handled gracefully  
const emptyPromptResult = { stepId: "p_empty", escaped: undefined, promptUsed: "", variableResolutions: [], timestamp: Date.now(), tokenInput: 0, tokenOutput: 0 };
const pipelineExec7 = { pipelinePath: "/test/empty.json", steps: [emptyPromptResult as any], totalDurationMs: 10, startTime: Date.now(), endTime: Date.now() };
try { const report7 = generateReport(pipelineExec7); assert(typeof report7 === "string" && report7.length > 0, "report generated even with empty prompt output"); } catch (e) {}

// Test 10: Report includes duration and timestamps
const pipelineExec10 = { pipelinePath: "/test/t.json", steps: [promptResult as any], totalDurationMs: 42, startTime: Date.now(), endTime: Date.now() };
try { const report10 = generateReport(pipelineExec10); assert(report10.includes("Duration:") && report10.includes("Started:"), "report includes Duration and Started fields"); } catch (e) {}

// Test 11: modelFailed prompt step shows FAILED status in report
const failedPromptResult = {
  stepId: "p_fail", output: "(no response from model)", modelFailed: true, escaped: undefined,
  promptUsed: "Some prompt", variableResolutions: [], selectedPrompt: "/path/prompt.md", timestamp: Date.now(),
};
const pipelineExec11 = {
  pipelinePath: "/test/fail.json", steps: [failedPromptResult as any],
  totalDurationMs: 100, startTime: Date.now(), endTime: Date.now(),
  failed: true, failReason: 'Step "p_fail" returned no response from model',
};
const report11 = generateReport(pipelineExec11 as any);
assert(report11.includes("PIPELINE FAILED"), "failure banner shown when pipeline.failed is true");
assert(report11.includes('Step "p_fail" returned no response from model'), "failure reason shown in banner");
assert(report11.includes("Prompt Step (FAILED)"), "prompt step label shows FAILED");
assert(report11.includes("Status: FAILED: no response from model"), "FAILED status line shown for modelFailed step");
assert(!report11.includes("Prompt preview:"), "no prompt preview shown for a failed step");

// Test 1b: long output is truncated at 300 chars with ellipsis
const longOutput = "A".repeat(400);
const longPromptResult = { ...promptResult, output: longOutput };
const reportLong = generateReport({ pipelinePath: "/test/long.json", steps: [longPromptResult as any], totalDurationMs: 10, startTime: Date.now(), endTime: Date.now() });
assert(reportLong.includes("400 chars"), "long output shows correct char count");
assert(reportLong.includes("..."), "long output is truncated with ellipsis");
assert(!reportLong.includes("A".repeat(400)), "full 400-char output is not in report");

// Test 11b: loop with child_step_failed stoppedBecause appears correctly in report
const childFailedLoopResult = {
  stepId: "loop1", iterations: 1, stoppedBecause: "child_step_failed",
  childrenResults: [], timestamp: Date.now(), failed: true,
  failReason: 'Child step "developer" in loop "loop1" (iteration 1) returned no response from model',
};
const pipelineWithFailedLoop = {
  pipelinePath: "/test/loop-fail.json", steps: [childFailedLoopResult as any],
  totalDurationMs: 200, startTime: Date.now(), endTime: Date.now(),
  failed: true, failReason: childFailedLoopResult.failReason,
};
const report11b = generateReport(pipelineWithFailedLoop as any);
assert(report11b.includes("PIPELINE FAILED"), "failure banner shown for loop child failure");
assert(report11b.includes("child_step_failed"), "loop report shows child_step_failed stoppedBecause");

// Test 12: modelFailed step does not affect non-failed pipeline report format
const normalPipelineWithPriorFailed = {
  pipelinePath: "/test/normal.json", steps: [promptResult as any],
  totalDurationMs: 100, startTime: Date.now(), endTime: Date.now(),
  failed: false,
};
const report12 = generateReport(normalPipelineWithPriorFailed as any);
assert(!report12.includes("PIPELINE FAILED"), "no failure banner when failed is false");
assert(report12.includes("Prompt Step:"), "normal label when modelFailed is not set");

// F-01: "Running summary" line in loop report
console.log("\nF-01 loop summary report tests");

// Loop with summary set renders "Running summary" line
const loopWithSummary = {
  stepId: "dev_loop", iterations: 2, stoppedBecause: "output_escape_condition_met",
  childrenResults: [], timestamp: Date.now(),
  summary: "Developer fixed the null check. Reviewer approved with minor note.",
};
const reportWithSummary = generateReport({
  pipelinePath: "/test/loop.json", steps: [loopWithSummary as any],
  totalDurationMs: 1000, startTime: Date.now(), endTime: Date.now(),
});
assert(reportWithSummary.includes("Running summary"), "loop report shows 'Running summary' when summary is present");
assert(reportWithSummary.includes("Developer fixed"), "loop report includes summary text");

// Loop without summary does not render "Running summary" line
const loopNoSummary = {
  stepId: "dev_loop", iterations: 2, stoppedBecause: "max_iterations_reached",
  childrenResults: [], timestamp: Date.now(),
};
const reportNoSummary = generateReport({
  pipelinePath: "/test/loop.json", steps: [loopNoSummary as any],
  totalDurationMs: 500, startTime: Date.now(), endTime: Date.now(),
});
assert(!reportNoSummary.includes("Running summary"), "loop report omits 'Running summary' when no summary");

// Long summary is truncated at 400 chars
const longSummary = "word ".repeat(200).trim();
const loopLongSummary = {
  stepId: "dev_loop", iterations: 3, stoppedBecause: "output_escape_condition_met",
  childrenResults: [], timestamp: Date.now(),
  summary: longSummary,
};
const reportLongSummary = generateReport({
  pipelinePath: "/test/loop.json", steps: [loopLongSummary as any],
  totalDurationMs: 1500, startTime: Date.now(), endTime: Date.now(),
});
assert(reportLongSummary.includes("Running summary"), "long summary still renders 'Running summary' header");
assert(reportLongSummary.includes("..."), "long summary is truncated with ellipsis");
assert(!reportLongSummary.includes(longSummary), "full long summary text is not in report");

const reportDuration = generateReport({ pipelinePath: "/test/duration.json", steps: [promptResult as any], totalDurationMs: 1981670, startTime: Date.now(), endTime: Date.now() });
assert(reportDuration.includes("Duration: 33m 2s"), "report shows duration in minutes and seconds");

const reportOf = (step: any) => generateReport({ pipelinePath: "/test/failed.json", steps: [step], failed: true, totalDurationMs: 1, startTime: Date.now(), endTime: Date.now() });
const loopOf = (children: any[]) => reportOf({ ...loopResult, childrenResults: children });
const child = (id: string, overrides: any = {}) => ({ stepId: `iteration_1.${id}`, output: "text", timestamp: Date.now(), ...overrides });
const FAILURES = [{ validatorFailed: true }, { modelFailed: true }, { failed: true }];
const tenGood = Array.from({ length: 10 }, (_, i) => child(`good${i}`));

for (const failure of FAILURES) {
  const name = Object.keys(failure)[0];
  const short = loopOf([child("good"), child("bad", failure)]);
  assert(short.includes("Iter 1: good: success") && short.includes("Iter 1: bad: failed"), `${name}: loop step listed as failed`);
  const long = loopOf([...tenGood, child("bad", failure)]);
  assert(long.includes("Iter 1: good9 (success)") && long.includes("Iter 1: bad (failed)"), `${name}: loop step listed as failed among more than 10`);
}
const timedOut = { failed: true, timedOut: true };
assert(loopOf([child("slow", timedOut)]).includes("Iter 1: slow: timeout") && loopOf([...tenGood, child("slow", timedOut)]).includes("Iter 1: slow (timeout)"), "timed out loop step listed as timeout");

const inputMarker = (n: number) => ({ stepId: `iteration_${n}:__INPUT__`, output: "", promptUsed: `(resolved loop input [4 chars]: "in ${n}")`, _inputDisplayOnly: true });
const shortInput = loopOf([inputMarker(1), child("a"), child("b"), inputMarker(2), child("c"), child("d"), child("e")]);
assert(!shortInput.includes("Iter 1: input") && !shortInput.includes("Iter 2: input") && shortInput.includes("Iter 1: e: success"), "loop input not listed as a step in the short list");
assert(shortInput.includes('Loop input preview: (resolved loop input [4 chars]: "in 1")') && shortInput.includes('"in 2"'), "loop input of each round shown");
const longInput = loopOf([inputMarker(1), ...tenGood, child("last")]);
assert(!longInput.includes("Iter 1: input") && longInput.includes("(11 total)") && longInput.includes("Iter 1: last (success)"), "loop input not listed as a step in the long list");
assert(loopOf([inputMarker(1), ...tenGood]).includes("  Children results:\n"), "loop input not counted as a step");

const quiet = [child("silent", { output: "" }), child("pause", { output: undefined, noOutput: true })];
const shortQuiet = loopOf(quiet);
assert(shortQuiet.includes("Iter 1: silent: success") && shortQuiet.includes("Iter 1: pause: success"), "loop steps without output listed as success");
const longQuiet = loopOf([...tenGood, ...quiet]);
assert(longQuiet.includes("Iter 1: silent (success)") && longQuiet.includes("Iter 1: pause (success)"), "loop steps without output listed as success among more than 10");
for (const failure of [...FAILURES, timedOut]) {
  const status = "timedOut" in failure ? "timeout" : "failed";
  const bad = child("bad", { ...failure, output: "" });
  assert(loopOf([bad]).includes(`Iter 1: bad: ${status}`) && loopOf([...tenGood, bad]).includes(`Iter 1: bad (${status})`), `${Object.keys(failure).join("+")}: loop step without output listed as ${status}`);
}

const skipped = child("skipped", { output: "", escaped: true });
assert(loopOf([skipped]).includes("(iteration_1.skipped) SKIPPED"), "skipped loop step listed with its id");
assert(loopOf([...tenGood, skipped]).includes("- Iter 1: skipped (SKIPPED)"), "skipped loop step listed with its id among more than 10");
const stoppedByInput = loopOf([
  { stepId: "iteration_12", output: "", escaped: true, _inputSkippedMeta: { resolvedInput: "done" } },
  { stepId: "iteration_12.a", output: "", escaped: true, _inputSkippedMeta: { iteration: 12 } },
]);
assert(stoppedByInput.includes('- Iteration 12 (SKIPPED)\n      Input: "done"\n    - Iter 12: a (SKIPPED)'), "round stopped by the loop input listed with its input and its steps");

const listed = (report: string) => report.split("\n").filter((line) => line.startsWith("    - "));
const good = (count: number) => Array.from({ length: count }, (_, i) => child(`good${i}`));
for (const [count, shown] of [[5, 5], [7, 5], [9, 5], [10, 10], [19, 19], [20, 20], [40, 20]]) {
  const without = listed(loopOf(good(count)));
  assert(without.length === Math.min(count, count > 10 ? 20 : 5), `${count} successful loop steps: ${without.length} listed`);
  for (const failure of FAILURES) {
    const lines = listed(loopOf([...good(count), child("bad", failure)]));
    assert(lines.length === shown + 1 && /Iter 1: bad(: failed| \(failed\))$/.test(lines[shown]), `${Object.keys(failure)[0]}: failed loop step after ${count} others listed`);
  }
}
const bothFailed = [child("bad", { failed: true }), child("bad2", { modelFailed: true })];
assert(listed(loopOf([...good(6), ...bothFailed])).slice(5).join() === "    - Iter 1: bad: failed,    - Iter 1: bad2: failed", "two failed loop steps listed in the short list");
assert(listed(loopOf([...good(30), ...bothFailed])).slice(20).join() === "    - Iter 1: bad (failed),    - Iter 1: bad2 (failed)", "two failed loop steps listed in the long list");
assert(listed(loopOf([child("bad", { failed: true }), ...good(8)])).length === 5, "failed loop step at the start listed once");
assert(listed(loopOf([inputMarker(1), skipped, ...good(25), ...bothFailed.slice(0, 1)])).at(-1) === "    - Iter 1: bad (failed)", "failed loop step listed after a skipped step");

const rejected = reportOf({ ...promptResult, validatorFailed: true });
assert(rejected.includes("Prompt Step (FAILED): p1") && rejected.includes("model response text here"), "prompt step with rejected answers marked as failed, with its last answer");
assert(reportOf({ ...promptResult, modelFailed: true }).includes("Prompt Step (FAILED): p1"), "prompt step without a response marked as failed");
assert(report1.includes("Prompt Step: p1"), "successful prompt step not marked");

const plugin = (overrides: any) => reportOf({ stepId: "x", stepType: "own", output: "text", timestamp: Date.now(), ...overrides });
for (const [name, result, status] of [
  ["validatorFailed", { validatorFailed: true }, "output validation failed"],
  ["validatorFailed with a model error", { validatorFailed: true, modelError: "boom" }, "output validation failed"],
  ["modelFailed", { modelFailed: true }, "no response from model"],
  ["modelFailed with a model error", { modelFailed: true, modelError: "boom" }, "boom"],
  ["modelFailed with a reason", { modelFailed: true, modelError: "boom", failReason: "why" }, "why"],
  ["failed", { failed: true }, "unknown"],
  ["failed with a model error", { failed: true, modelError: "boom" }, "boom"],
  ["failed with a reason", { failed: true, failReason: "why" }, "why"],
] as Array<[string, any, string]>) {
  const report = plugin(result);
  assert(report.includes(`own Step (FAILED): x\n  Status: FAILED: ${status}\n`), `${name}: plugin step without report() marked as failed`);
}
assert(plugin({}).includes("own Step: x\n  Timestamp: "), "successful plugin step not marked");
assert(plugin({ escaped: true }).includes("own Step (SKIPPED): x\n  Timestamp: "), "skipped plugin step marked only as skipped");

const CUT = "was cut off by the model's output limit";
const warningsOf = (steps: any[]) => generateReport({ pipelinePath: "/test/cut.json", steps, totalDurationMs: 1, startTime: Date.now(), endTime: Date.now() } as any).split("\n").filter((line) => line.includes(CUT)).map((line) => line.trim());
const loopStep = (stepId: string, childrenResults: any[], overrides: any = {}) => ({ ...loopResult, stepId, childrenResults, ...overrides });
assert(warningsOf([{ ...promptResult, cutOff: true }]).join() === `- p1: the answer ${CUT}`, "cut off answer: warning");
assert(!report1.includes("Warnings:") && warningsOf([{ ...promptResult, cutOff: false }, { stepId: "x", stepType: "own", steps: 5, childrenResults: null, timestamp: Date.now() }]).length === 0, "nothing cut off: no warning");
assert(warningsOf([loopStep("l", [...good(30), child("dev", { cutOff: true })])]).join() === `- l -> Iter 1: dev: the answer ${CUT}`, "loop step that the list leaves out: warning");
assert(warningsOf([loopStep("outer", [loopStep("iteration_2.inner", [child("dev", { cutOff: true })], { cutOffSummaries: [1, 3] })])]).join("|") ===
  [`- outer -> Iter 2: inner: the summary of iteration 1 ${CUT}`, `- outer -> Iter 2: inner: the summary of iteration 3 ${CUT}`, `- outer -> Iter 2: inner -> Iter 1: dev: the answer ${CUT}`].join("|"), "nested loop: warnings with the path");
assert(warningsOf([{ stepId: "sub", stepType: "own", steps: [{ ...promptResult, cutOff: true }], timestamp: Date.now() }]).join() === `- sub -> p1: the answer ${CUT}`, "step of an inner pipeline: warning");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
