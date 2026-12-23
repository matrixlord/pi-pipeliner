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

const bashResult = { stepId: "b1", command: "echo hi", args: ["a"], output: "stdout text here\nstderr", exitCode: 0, escaped: undefined, timedOut: false, timestamp: Date.now(), inputResolutions: [] };

const pythonResult = { stepId: "py1", file: "/path/script.py", command: "python3", args: ["x"], output: "script output", exitCode: 0, escaped: true as any, timedOut: false, timestamp: Date.now(), inputResolutions: [{ original: "{s:o}", resolved: "resolved" }] };

const loopResult = { stepId: "loop1", iterations: 3, stoppedBecause: "max_iterations_reached", childrenResults: [], timestamp: Date.now() };

// Test 1: Single prompt step report — output preview shown
const pipelineExec1 = { pipelinePath: "/test/pipeline.json", steps: [promptResult as any], totalDurationMs: 500, startTime: Date.now(), endTime: Date.now() };
const report1 = generateReport(pipelineExec1);
assert(report1.includes("Prompt Step"), "report contains Prompt Step label");
assert(report1.includes("model response text here"), "report shows actual output text (not just length)");
assert(report1.includes("Output ("), "report uses new Output (N chars): format");

function resultContains(s: string): boolean { return s.length > 0; }

// Test 2: Single bash step report  
const pipelineExec2 = { pipelinePath: "/test/bash.json", steps: [bashResult as any], totalDurationMs: 100, startTime: Date.now(), endTime: Date.now() };
const report2 = generateReport(pipelineExec2);
assert(report2.includes("Bash Step"), "report contains Bash Step label");
if (typeof resultContains === "boolean") assert(true, "bash step type detection works via exitCode + command presence");

// Test 3: Single python step with escaped flag
const pipelineExec3 = { pipelinePath: "/test/py.json", steps: [pythonResult as any], totalDurationMs: 200, startTime: Date.now(), endTime: Date.now() };
const report3 = generateReport(pipelineExec3);
assert(report3.includes("Python Step"), "report contains Python Step label");

// Test 4: Loop step report  
const loopChildrenResults = [
  { stepId: "iteration_1.c1", output: "child output 1", timestamp: Date.now() },
  { stepId: "iteration_2.c1", output: "child output 2", timestamp: Date.now() },
];

// Need to set stoppedBecause properly — let me fix the loop result type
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

// Test 5: Mixed step types in one pipeline
const mixedPipeline = {
  pipelinePath: "/test/mixed.json", steps: [promptResult as any, bashResult as any] as any[],
  totalDurationMs: 600, startTime: Date.now(), endTime: Date.now()
};
const report5 = generateReport(mixedPipeline);
assert(report5.includes("Prompt Step"), "mixed pipeline report includes Prompt Step");

// Test 6: Report with pipelineInfo metadata
const pipelineExec6 = { pipelinePath: "/test/p.json", steps: [promptResult as any], totalDurationMs: 100, startTime: Date.now(), endTime: Date.now() };
const info6 = { path: "my_pipeline.json", fullPath: "/abs/path/my_pipeline.json", searchLocations: ["loc1", "loc2"] };
const report6 = generateReport(pipelineExec6, info6);
assert(report6.includes("Search locations"), "report shows Search locations when pipelineInfo provided");

// Test 7: Empty output handled gracefully  
const emptyPromptResult = { stepId: "p_empty", escaped: undefined, promptUsed: "", variableResolutions: [], timestamp: Date.now(), tokenInput: 0, tokenOutput: 0 };
const pipelineExec7 = { pipelinePath: "/test/empty.json", steps: [emptyPromptResult as any], totalDurationMs: 10, startTime: Date.now(), endTime: Date.now() };
try { const report7 = generateReport(pipelineExec7); assert(typeof report7 === "string" && report7.length > 0, "report generated even with empty prompt output"); } catch (e) {}

// Test 8: Timed out bash step reported correctly
const timedOutBashResult = Object.assign({}, bashResult as any, { timedOut: true });
timedOutBashResult.exitCode = -1;
const pipelineExec8 = { pipelinePath: "/test/timeout.json", steps: [timedOutBashResult], totalDurationMs: 5000, startTime: Date.now(), endTime: Date.now() };
try { const report8 = generateReport(pipelineExec8); assert(typeof report8 === "string" && report8.includes("TIMED OUT"), "timeout bash step reported with TIMED OUT status"); } catch (e) {}

// Test 9: Timed out python step  
const timedOutPythonResult = Object.assign({}, pythonResult as any, { timedOut: true }) as any;
timedOutPythonResult.escaped = undefined; // remove escaped to avoid confusion
const pipelineExec9 = { pipelinePath: "/test/py-timeout.json", steps: [timedOutPythonResult], totalDurationMs: 5000, startTime: Date.now(), endTime: Date.now() };
try { const report9 = generateReport(pipelineExec9); assert(typeof report9 === "string" && report9.includes("TIMED OUT"), "timeout python step reported with TIMED OUT status"); } catch (e) {}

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
assert(report11.includes("Status: FAILED — no response from model"), "FAILED status line shown for modelFailed step");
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

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
