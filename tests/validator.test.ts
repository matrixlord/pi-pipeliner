// Tests for the validator field on prompt steps.
//
// prompt.ts and executor.ts cannot be imported directly (transitive SDK dependency).
// Tests validate parser behaviour and validator execution semantics inline using
// the same logic as the implementation.

import { parsePipeline, validatePipeline } from "../pipeline/parser.js";
import * as fs from "fs";
import * as path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// ─── Parser: validator field validation ──────────────────────────────────────

console.log("Parser: validator field validation on top-level prompt steps");

function validateValidatorField(value: any): { ok: true } | { ok: false; error: string } {
  // Exact condition from parser.ts
  if (typeof value !== "string" || !value.trim()) {
    return { ok: false, error: "validator must be a non-empty string" };
  }
  return { ok: true };
}

assert(validateValidatorField("validate-output.sh").ok === true, "validator: script name accepted");
assert(validateValidatorField("my-validator.sh").ok === true, "validator: any non-empty string accepted");
assert(validateValidatorField("").ok === false, "validator: empty string rejected");
assert(validateValidatorField("   ").ok === false, "validator: whitespace-only string rejected");
assert(validateValidatorField(null).ok === false, "validator: null rejected");
assert(validateValidatorField(42).ok === false, "validator: number rejected");
assert(validateValidatorField([]).ok === false, "validator: array rejected");

// ─── Parser: validator in loop children ──────────────────────────────────────

console.log("\nParser: validator field validation in loop children");

assert(validateValidatorField("check.sh").ok === true, "validator in loop child: script name accepted");
assert(validateValidatorField("").ok === false, "validator in loop child: empty string rejected");

// ─── parsePipeline: validator field accepted ──────────────────────────────────

console.log("\nParsePipeline: validator field passes parse-time validation");

{
  const pipeline = JSON.stringify([{
    id: "step1",
    type: "prompt",
    path: "hello.md",
    validator: "validate-output.sh"
  }]);
  const result = parsePipeline(pipeline);
  assert(result.success === true, "parsePipeline accepts validator field on prompt step");
}

{
  const pipeline = JSON.stringify([{
    id: "loop1",
    type: "loop",
    max: 3,
    outputEscapeCondition: { "child1": "{{DONE}}" },
    children: [{
      id: "child1",
      type: "prompt",
      path: "hello.md",
      validator: "validate-output.sh"
    }]
  }]);
  const result = parsePipeline(pipeline);
  assert(result.success === true, "parsePipeline accepts validator on loop child prompt step");
}

{
  const pipeline = JSON.stringify([{
    id: "step1",
    type: "prompt",
    path: "hello.md",
    validator: ""
  }]);
  const result = parsePipeline(pipeline);
  assert(result.success === false, "parsePipeline rejects empty validator string");
  assert(result.error?.includes("validator") === true, "error message mentions validator");
}

{
  const pipeline = JSON.stringify([{
    id: "step1",
    type: "prompt",
    path: "hello.md",
    validator: 42
  }]);
  const result = parsePipeline(pipeline);
  assert(result.success === false, "parsePipeline rejects non-string validator");
}

// ─── validatePipeline: validator script path resolution ──────────────────────

console.log("\nValidatePipeline: validator script file resolution");

const tmpDir = fs.mkdtempSync(`${process.env.TEMP || "/tmp"}/pipeliner-validator-test-`);
const tmpScriptsDir = path.join(tmpDir, ".pi", "scripts");
const tmpPromptsDir = path.join(tmpDir, ".pi", "prompts");
fs.mkdirSync(tmpScriptsDir, { recursive: true });
fs.mkdirSync(tmpPromptsDir, { recursive: true });

const testScript = path.join(tmpScriptsDir, "test-validator.sh");
const testPrompt = path.join(tmpPromptsDir, "hello.md");
fs.writeFileSync(testScript, "#!/usr/bin/env bash\nexit 0", { mode: 0o755 });
fs.writeFileSync(testPrompt, "# test prompt");

// Override cwd-based resolution by using absolute paths
try {
  {
    const pipeline = JSON.stringify([{
      id: "step1",
      type: "prompt",
      path: testPrompt,
      validator: testScript
    }]);
    const result = parsePipeline(pipeline);
    if (result.success) {
      const valResult = validatePipeline(result.pipeline!, path.join(tmpDir, "test.json"));
      assert(valResult.success === true, "validatePipeline accepts existing validator script (absolute path)");
    }
  }

  {
    const pipeline = JSON.stringify([{
      id: "step1",
      type: "prompt",
      path: testPrompt,
      validator: "/nonexistent/path/to/validator.sh"
    }]);
    const result = parsePipeline(pipeline);
    if (result.success) {
      const valResult = validatePipeline(result.pipeline!, path.join(tmpDir, "test.json"));
      assert(valResult.success === false, "validatePipeline rejects non-existent validator script");
      assert(valResult.errors?.some(e => e.includes("validator")) === true, "error mentions validator");
    }
  }
} finally {
  try { fs.rmSync(tmpDir, { recursive: true }); } catch (e) {}
}

// ─── Validator execution semantics ───────────────────────────────────────────

console.log("\nValidator execution semantics");

// Mirrors runValidatorScript logic from prompt.ts
async function runValidatorScript(scriptPath: string, input: string): Promise<{ exitCode: number; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const proc = spawn("bash", [scriptPath], { cwd: process.cwd() });
    proc.stdout?.setEncoding("utf8").on("data", (d: string) => { stdout += d; });
    proc.stderr?.setEncoding("utf8").on("data", (d: string) => { stderr += d; });
    proc.on("close", (code: number | null) => {
      resolve({ exitCode: code ?? 1, stdout: (stdout + stderr).trim() });
    });
    proc.on("error", (err: Error) => {
      resolve({ exitCode: 1, stdout: err.message });
    });
    proc.stdin?.write(input);
    proc.stdin?.end();
  });
}

// ─── Validator debug log format ──────────────────────────────────────────────

console.log("\nValidator debug log format");

// Mirrors the debug log lines in prompt.ts

function validatorInitialResponseLog(output: string): string {
  return `  [validator] initial model response (${output.length} chars):\n${output}`;
}

function validatorAttemptLog(scriptPath: string, attempt: number, max: number): string {
  return `  [validator] → ${scriptPath} (attempt ${attempt}/${max})`;
}

function validatorResultLog(exitCode: number, stdout: string): string {
  return `  [validator] ← exit=${exitCode}: ${stdout || "(no output)"}`;
}

function validatorRePromptLog(length: number): string {
  return `  [validator] re-prompting session (${length} chars)`;
}

function validatorModelResponseLog(output: string): string {
  return `  [validator] model response (${output.length} chars):\n${output}`;
}

// Initial response is logged before the first validator attempt
{
  const output = "# Review\n\n## Verdict\n{{APPROVED}}";
  const log = validatorInitialResponseLog(output);
  assert(log.includes("[validator] initial model response"), "initial response log has correct label");
  assert(log.includes(`(${output.length} chars)`), "initial response log includes char count");
  assert(log.includes(output), "initial response log includes full output");
  assert(log.startsWith("  [validator]"), "initial response log has correct indent");
}

// First attempt log includes script path and attempt number
{
  const log = validatorAttemptLog("/path/to/validate.sh", 1, 10);
  assert(log.includes("[validator] →"), "attempt log uses → arrow");
  assert(log.includes("(attempt 1/10)"), "attempt log includes attempt counter");
  assert(log.includes("/path/to/validate.sh"), "attempt log includes script path");
}

// Result log shows exit code and stdout on same line
{
  const passLog = validatorResultLog(0, "{{VALID}}");
  assert(passLog.includes("exit=0"), "pass result log shows exit=0");
  assert(passLog.includes("{{VALID}}"), "pass result log shows stdout");

  const failLog = validatorResultLog(1, "Your review response is invalid.\n\n[Violations]\n- missing verdict");
  assert(failLog.includes("exit=1"), "fail result log shows exit=1");
  assert(failLog.startsWith("  [validator] ←"), "result log uses ← arrow");

  const emptyLog = validatorResultLog(0, "");
  assert(emptyLog.includes("(no output)"), "empty stdout shown as (no output)");
}

// Re-prompt log shows length of message being sent
{
  const msg = "Your review response is invalid.\n\n[Violations]\n- missing verdict";
  const log = validatorRePromptLog(msg.length);
  assert(log.includes("[validator] re-prompting session"), "re-prompt log has correct label");
  assert(log.includes(`(${msg.length} chars)`), "re-prompt log includes char count");
}

// Subsequent model response log is same format as initial
{
  const output = "# Review\n\n## Verdict\n{{NEEDS CHANGES}}";
  const log = validatorModelResponseLog(output);
  assert(log.includes("[validator] model response"), "model response log has correct label");
  assert(log.includes(`(${output.length} chars)`), "model response log includes char count");
  assert(log.includes(output), "model response log includes full output");
}

// ─── Validator retry counter semantics ───────────────────────────────────────

console.log("\nValidator retry counter semantics");

const MAX_VALIDATOR_RETRIES = 10;

function simulateValidatorLoop(responses: Array<{ passes: boolean }>): { passed: boolean; attemptsUsed: number } {
  // Mirrors the validator loop in prompt.ts
  for (let vAttempt = 0; vAttempt < MAX_VALIDATOR_RETRIES; vAttempt++) {
    if (responses[vAttempt]?.passes) return { passed: true, attemptsUsed: vAttempt + 1 };
    if (vAttempt === MAX_VALIDATOR_RETRIES - 1) break;
  }
  return { passed: false, attemptsUsed: MAX_VALIDATOR_RETRIES };
}

// Passes on first attempt
{
  const r = simulateValidatorLoop([{ passes: true }]);
  assert(r.passed === true, "validator: passes on first attempt");
  assert(r.attemptsUsed === 1, "validator: 1 attempt used when passes immediately");
}

// Fails once, passes on second attempt
{
  const r = simulateValidatorLoop([{ passes: false }, { passes: true }]);
  assert(r.passed === true, "validator: passes on second attempt after one failure");
  assert(r.attemptsUsed === 2, "validator: 2 attempts used");
}

// All 10 attempts fail → validatorFailed
{
  const responses = Array(10).fill({ passes: false });
  const r = simulateValidatorLoop(responses);
  assert(r.passed === false, "validator: fails after all 10 attempts exhausted");
  assert(r.attemptsUsed === 10, "validator: exactly 10 attempts used");
}

// Passes on last allowed attempt (10th)
{
  const responses = [...Array(9).fill({ passes: false }), { passes: true }];
  const r = simulateValidatorLoop(responses);
  assert(r.passed === true, "validator: passes on 10th attempt");
  assert(r.attemptsUsed === 10, "validator: 10 attempts used");
}

// ─── Validator script execution (async, wrapped to avoid top-level await) ─────

const TEST_VALIDATOR = path.join(path.dirname(fileURLToPath(import.meta.url)), "mocks", "test-validator.sh");

async function runScriptTests() {
  console.log("\nValidator script execution via stdin");

  const cases: Array<[string, number, string]> = [
    ["pass", 0, "exit 0 when script receives passing input"],
    ["fail", 1, "exit 1 when script receives failing input"],
    ["anything else", 1, "exit 1 for any non-passing input"],
    ["", 1, "exit 1 for empty input"],
  ];

  for (const [input, expectedExit, msg] of cases) {
    const { exitCode } = await runValidatorScript(TEST_VALIDATOR, input);
    assert(exitCode === expectedExit, msg);
  }

  // Verify stdout is captured on failure
  const { exitCode, stdout } = await runValidatorScript(TEST_VALIDATOR, "bad input");
  assert(exitCode === 1, "exit 1 for bad input (stdout capture check)");
  assert(stdout.length > 0, "stdout from failing validator is captured");
}

runScriptTests().then(() => {
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
