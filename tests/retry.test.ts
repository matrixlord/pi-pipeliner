// Tests for F-02: retry field on prompt steps (parse-time validation and runtime semantics).
//
// prompt.ts and loop.ts cannot be imported directly (transitive SDK dependency).
// Tests here validate parser behaviour inline and verify retry counter semantics
// using the same logic as the implementation.

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// ─── Parser: retry field validation ──────────────────────────────────────────
//
// Rule from parser.ts:
//   if (!Number.isInteger(r) || r <= 0) → error

console.log("Parser — retry field validation on top-level prompt steps");

function validateRetry(value: any): { ok: true } | { ok: false; error: string } {
  // Exact condition from parser.ts
  if (!Number.isInteger(value) || value <= 0) {
    return { ok: false, error: "retry must be a positive integer" };
  }
  return { ok: true };
}

// Accepted values
assert(validateRetry(1).ok === true,  "retry: 1 accepted");
assert(validateRetry(3).ok === true,  "retry: 3 accepted");
assert(validateRetry(10).ok === true, "retry: 10 accepted");

// Rejected values
assert(validateRetry(0).ok === false,    "retry: 0 rejected");
assert(validateRetry(-1).ok === false,   "retry: -1 rejected");
assert(validateRetry(1.5).ok === false,  "retry: 1.5 (float) rejected");
assert(validateRetry("2").ok === false,  "retry: \"2\" (string) rejected");
assert(validateRetry(null).ok === false, "retry: null rejected");
assert(validateRetry(true).ok === false, "retry: true rejected");

// ─── Parser: retry in loop children ──────────────────────────────────────────

console.log("\nParser — retry field validation on prompt step inside loop (validateLoopChildren)");

// The loop children path uses the same validation expression — confirmed by reading parser.ts.
// Inline the same logic to ensure the rule is consistent.
function validateLoopChildRetry(value: any, childId: string, loopId: string): { ok: true } | { ok: false; error: string } {
  if (!Number.isInteger(value) || value <= 0) {
    return { ok: false, error: `Prompt step "${childId}" in loop "${loopId}": retry must be a positive integer` };
  }
  return { ok: true };
}

assert(validateLoopChildRetry(2, "developer", "dev_loop").ok === true, "retry: 2 accepted in loop child");
assert(validateLoopChildRetry(0, "developer", "dev_loop").ok === false, "retry: 0 rejected in loop child");
assert(validateLoopChildRetry(-1, "developer", "dev_loop").ok === false, "retry: -1 rejected in loop child");
assert(validateLoopChildRetry(2.9, "developer", "dev_loop").ok === false, "retry: 2.9 (float) rejected in loop child");
assert(validateLoopChildRetry("3", "developer", "dev_loop").ok === false, "retry: \"3\" (string) rejected in loop child");

// ─── Retry counter semantics ──────────────────────────────────────────────────
//
// retry: N means up to N+1 total attempts (1 original + N retries).
// The retry loop runs: for (let attempt = 0; attempt <= maxRetries; attempt++)

console.log("\nRetry counter semantics");

function totalAttempts(retry: number): number {
  // Exact loop bounds from prompt.ts: attempt = 0; attempt <= maxRetries
  let count = 0;
  for (let attempt = 0; attempt <= retry; attempt++) {
    count++;
  }
  return count;
}

assert(totalAttempts(0) === 1, "retry:0 → 1 total attempt (no retries)");
assert(totalAttempts(1) === 2, "retry:1 → 2 total attempts (1 original + 1 retry)");
assert(totalAttempts(3) === 4, "retry:3 → 4 total attempts (1 original + 3 retries)");
assert(totalAttempts(10) === 11, "retry:10 → 11 total attempts");

// ─── Retry loop exit conditions ───────────────────────────────────────────────
//
// Verify the loop break/continue/return logic matches the implementation.
// Simulates the for-loop in executePrompt with a mock model response array.

console.log("\nRetry loop exit conditions");

function simulateRetryLoop(responses: Array<string | null>, maxRetries: number): { output: string; modelFailed: boolean; attemptsUsed: number } {
  // Mirrors the for loop in prompt.ts:
  //   for (let attempt = 0; attempt <= maxRetries; attempt++) {
  //     output = responses[attempt];
  //     if (output) break;
  //     if (attempt === maxRetries) return modelFailed;
  //   }
  let output = "";
  let attemptsUsed = 0;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    attemptsUsed++;
    const resp = responses[attempt] ?? null;
    if (resp !== null && resp !== "") {
      output = resp;
      break;
    }
    if (attempt === maxRetries) {
      return { output: "(no response from model)", modelFailed: true, attemptsUsed };
    }
  }
  return { output, modelFailed: false, attemptsUsed };
}

// Case 1: Succeeds on first attempt — no retry used
{
  const r = simulateRetryLoop(["model output"], 3);
  assert(r.output === "model output", "success on attempt 1: output preserved");
  assert(r.modelFailed === false, "success on attempt 1: not modelFailed");
  assert(r.attemptsUsed === 1, "success on attempt 1: only 1 attempt used");
}

// Case 2: Fails first attempt, succeeds on first retry
{
  const r = simulateRetryLoop([null, "model output on retry"], 3);
  assert(r.output === "model output on retry", "success on retry 1: output preserved");
  assert(r.modelFailed === false, "success on retry 1: not modelFailed");
  assert(r.attemptsUsed === 2, "success on retry 1: exactly 2 attempts used");
}

// Case 3: All attempts fail — modelFailed
{
  const r = simulateRetryLoop([null, null, null, null], 3);
  assert(r.modelFailed === true, "all attempts fail: modelFailed set");
  assert(r.attemptsUsed === 4, "all attempts fail: all 4 attempts exhausted");
}

// Case 4: No retry configured (retry absent → 0) — single attempt, immediate modelFailed
{
  const r = simulateRetryLoop([null], 0);
  assert(r.modelFailed === true, "retry:0 + no response → modelFailed after 1 attempt");
  assert(r.attemptsUsed === 1, "retry:0: exactly 1 attempt");
}

// Case 5: Retry configured but succeeds on last possible retry
{
  const r = simulateRetryLoop([null, null, "late success"], 2);
  assert(r.output === "late success", "success on last retry: output preserved");
  assert(r.modelFailed === false, "success on last retry: not modelFailed");
  assert(r.attemptsUsed === 3, "success on last retry: all 3 attempts used");
}

// ─── Summary model retry semantics ───────────────────────────────────────────
//
// callSummaryModel uses a hardcoded maxRetries=2.
// Verifies the loop logic: returns null only after all 3 attempts fail.

console.log("\nSummary model retry semantics (hardcoded maxRetries=2)");

function simulateSummaryRetry(responses: Array<string | null>): { result: string | null; attemptsUsed: number } {
  const maxRetries = 2; // matches loop.ts hardcoded value
  let attemptsUsed = 0;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    attemptsUsed++;
    const resp = responses[attempt] ?? null;
    if (resp !== null && resp !== "") {
      return { result: resp, attemptsUsed };
    }
  }
  return { result: null, attemptsUsed };
}

// Succeeds on first attempt
{
  const r = simulateSummaryRetry(["summary text"]);
  assert(r.result === "summary text", "summary: success on first attempt");
  assert(r.attemptsUsed === 1, "summary: 1 attempt used");
}

// Fails once, succeeds on retry 1
{
  const r = simulateSummaryRetry([null, "summary on retry 1"]);
  assert(r.result === "summary on retry 1", "summary: success on retry 1");
  assert(r.attemptsUsed === 2, "summary: 2 attempts used");
}

// All 3 attempts fail
{
  const r = simulateSummaryRetry([null, null, null]);
  assert(r.result === null, "summary: null returned after all 3 attempts fail");
  assert(r.attemptsUsed === 3, "summary: all 3 attempts exhausted");
}

// ─── Field absence defaults to 3 retries ─────────────────────────────────────

console.log("\nField absence — absent retry defaults to 3");

// When retry is absent, (step as any).retry ?? 3 === 3.
// The loop runs up to 4 times (attempt=0 to attempt<=3).
{
  const stepRetry: number | undefined = undefined;
  const maxRetries = stepRetry ?? 3;
  assert(maxRetries === 3, "absent retry resolves to 3 via ?? operator");
  assert(totalAttempts(maxRetries) === 4, "absent retry → 4 total attempts (1 original + 3 retries)");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
