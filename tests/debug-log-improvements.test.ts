// Tests for S-16: debug log improvements.
//
// loop.ts / executor.ts / prompt.ts cannot be imported directly because they
// transitively import @earendil-works/pi-coding-agent. Tests inline the exact
// expressions from each fix and verify the expected output.

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// ─── S-16a: session tools log distinguishes undefined / empty / non-empty ──────

console.log("S-16a — session tools log: unrestricted branch");

function sessionToolsLog(tools: string[] | undefined): string {
  // Mirrors the if/else in prompt.ts
  if (tools === undefined) {
    return `Session tools: (unrestricted)`;
  } else if (tools.length === 0) {
    return `Session tools: (none — no tools allowed)`;
  } else {
    return `Session tools restricted to: [${tools.join(", ")}]`;
  }
}

assert(sessionToolsLog(undefined) === "Session tools: (unrestricted)", "undefined tools → unrestricted");
assert(sessionToolsLog([]) === "Session tools: (none — no tools allowed)", "empty tools array → none message");
assert(sessionToolsLog(["read", "grep"]) === "Session tools restricted to: [read, grep]", "non-empty tools → restricted");
assert(sessionToolsLog(["bash"]) === "Session tools restricted to: [bash]", "single tool → restricted");
assert(!sessionToolsLog(undefined).includes("restricted to"), "unrestricted message never says 'restricted to'");
assert(!sessionToolsLog([]).includes("unrestricted"), "empty tools message does not say unrestricted");

// ─── S-16b: "append (template):" label distinguishes template from resolved ───
//
// Fix in executor.ts:
//   Before: debugLog(`  append: ${appendStr...}`)
//   After:  debugLog(`  append (template): ${appendStr...}`)

console.log("\nS-16b — append field logged as 'append (template):'");

function buildAppendLine(raw: string): string {
  // Mirrors executor.ts debug log for append field
  return `  append (template): ${raw.substring(0, 200)}${raw.length > 200 ? "..." : ""}`;
}

assert(buildAppendLine("some text").startsWith("  append (template):"), "label starts with 'append (template):'");
assert(!buildAppendLine("some text").startsWith("  append:"), "old 'append:' label no longer used");
assert(buildAppendLine("x".repeat(201)).endsWith("..."), "long templates are truncated with ellipsis");
assert(buildAppendLine("x".repeat(200)).endsWith("x"), "200-char template not truncated");

// ─── S-16c: deduplication — step output logged once, not twice ────────────────
//
// Fix in loop.ts: removed the standalone debug log block that printed child output
// after childResults.push(result). The executeStep branches in executor.ts already
// log step output, so the loop.ts block was a duplicate.
//
// The assignment expression (result.output ?? summary ?? "") is unchanged and still
// used in loop.ts for parentVariables. Only the redundant log was removed.

console.log("\nS-16c — loop child output assignment expression unchanged after log removal");

function resolveChildOutput(result: { output?: string; summary?: string }): string {
  // Unchanged assignment expression in loop.ts
  return result.output ?? (result as any).summary ?? "";
}

assert(resolveChildOutput({ output: "step out" }) === "step out", "assignment uses output when present");
assert(resolveChildOutput({ summary: "loop summary" }) === "loop summary", "assignment falls back to summary");
assert(resolveChildOutput({}) === "", "empty string when neither present");
assert(
  resolveChildOutput({ output: "", summary: "should be ignored" }) === "",
  "empty-string output is not nullish — summary not substituted"
);
assert(resolveChildOutput({ output: undefined, summary: undefined }) === "", "no crash with all undefined");

// ─── S-16d: severity prefixes on warn/error debugLog calls ───────────────────
//
// Fixes:
//   executor.ts: "PIPELINE FAILURE:" → "[ERROR] PIPELINE FAILURE:"
//   loop.ts child failed: "Loop stopped:" → "[ERROR] Loop stopped:"
//   loop.ts summary: "  WARNING: summary model..." → "[WARN] summary model..."

console.log("\nS-16d — severity prefixes");

const pipelineFailureMsg = (reason: string) =>
  `[ERROR] PIPELINE FAILURE: ${reason} — stopping pipeline immediately`;

const loopChildFailedMsg = (loopId: string, reason: string) =>
  `[ERROR] Loop "${loopId}" stopped: ${reason}`;

const summaryFailedMsg = (childScope: string) =>
  `[WARN] summary model call failed — {${childScope}:output} unchanged`;

assert(pipelineFailureMsg("step x failed").startsWith("[ERROR]"), "pipeline failure starts with [ERROR]");
assert(pipelineFailureMsg("step x failed").includes("PIPELINE FAILURE:"), "pipeline failure label preserved");
assert(pipelineFailureMsg("reason").includes("stopping pipeline immediately"), "pipeline failure suffix preserved");

assert(loopChildFailedMsg("my_loop", "no response").startsWith("[ERROR]"), "loop child failure starts with [ERROR]");
assert(loopChildFailedMsg("my_loop", "reason").includes('"my_loop"'), "loop id preserved in child failure message");

assert(summaryFailedMsg("my_loop").startsWith("[WARN]"), "summary failed starts with [WARN]");
assert(!summaryFailedMsg("my_loop").includes("WARNING:"), "old inline 'WARNING:' prefix removed");
assert(summaryFailedMsg("my_loop").includes("summary model call failed"), "summary failed body preserved");
assert(summaryFailedMsg("my_loop").includes("{my_loop:output}"), "childScope:output key preserved");

// ─── S-17: collapse excessive blank lines in model output ────────────────────
//
// Fix in prompt.ts: accumulatedText.trim().replace(/\n{3,}/g, "\n\n")
// QWEN emits blank \n deltas around tool calls — this collapses runs of 3+
// consecutive newlines down to 2, preserving intentional paragraph breaks.

console.log("\nS-17 — model output blank-line collapsing");

function cleanOutput(raw: string): string {
  return raw.trim().replace(/\n{3,}/g, "\n\n");
}

assert(cleanOutput("a\n\n\n\n\nb") === "a\n\nb", "3+ newlines collapsed to 2");
assert(cleanOutput("a\n\n\n\n\n\n\n\n\nb") === "a\n\nb", "many newlines collapsed to 2");
assert(cleanOutput("a\n\nb") === "a\n\nb", "2 newlines preserved as-is");
assert(cleanOutput("a\nb") === "a\nb", "single newline preserved as-is");
assert(cleanOutput("a\n\n\n\nb\n\n\n\nc") === "a\n\nb\n\nc", "multiple runs each collapsed independently");
assert(cleanOutput("  \n\n\na\n\n\n\nb\n  ") === "a\n\nb", "leading/trailing whitespace trimmed and inner runs collapsed");
assert(cleanOutput("no blank lines here") === "no blank lines here", "plain text unchanged");
assert(cleanOutput("") === "", "empty string unchanged");

// ─── S-18: tool call debug log lines ─────────────────────────────────────────
//
// Additions in prompt.ts session.subscribe():
//   tool_execution_start → debugLog(`  [tool] → ${toolName}(${args})`)
//   tool_execution_end   → debugLog(`  [tool] ← ${toolName}${isError ? " [error]" : ""} ${result}`)
// Both truncate JSON at 300 chars and only fire when isDebug is true.

console.log("\nS-18 — tool call debug log format");

function toolStartLog(toolName: string, args: unknown): string {
  const raw = JSON.stringify(args);
  const truncated = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
  return `  [tool] → ${toolName}(${truncated})`;
}

function toolEndLog(toolName: string, result: unknown, isError: boolean): string {
  const raw = JSON.stringify(result);
  const truncated = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
  return `  [tool] ← ${toolName}${isError ? " [error]" : ""} ${truncated}`;
}

assert(toolStartLog("read_file", { path: "a.gd" }).startsWith("  [tool] → read_file("), "start line arrow format");
assert(toolStartLog("read_file", { path: "a.gd" }).includes('"path":"a.gd"'), "start line includes args");
assert(toolEndLog("read_file", { content: "ok" }, false).startsWith("  [tool] ← read_file "), "end line arrow format, no error");
assert(!toolEndLog("bash", {}, false).includes("[error]"), "no [error] tag when isError false");
assert(toolEndLog("bash", {}, true).includes("[error]"), "[error] tag present when isError true");
assert(toolEndLog("bash", {}, true).includes("← bash [error]"), "[error] tag positioned after tool name");

const longArgs = { data: "x".repeat(400) };
const startLine = toolStartLog("write_file", longArgs);
assert(startLine.endsWith("…)"), "args truncated with ellipsis when over 300 chars");
assert(startLine.length < "  [tool] → write_file(".length + 305, "truncated args line stays within bounds");

const longResult = { output: "y".repeat(400) };
const endLine = toolEndLog("write_file", longResult, false);
assert(endLine.endsWith("…"), "result truncated with ellipsis when over 300 chars");
assert(endLine.length < "  [tool] ← write_file ".length + 305, "truncated result line stays within bounds");

const shortArgs = { path: "f.gd" };
const shortStart = toolStartLog("read_file", shortArgs);
assert(!shortStart.endsWith("…)"), "short args not truncated");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
