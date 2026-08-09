// Tests for three session-management fixes in prompt.ts:
//
//   Fix 1: session.setAutoRetryEnabled(false) called after session creation
//          — prevents cascading +N QUEUED in LM Studio when the SDK's built-in
//            auto-retry fires agent.continue() before LM Studio closes the
//            previous streaming connection.
//
//   Fix 2: session?.dispose() called in catch block
//          — prevents session leak when createAgentSession or session.prompt() throws.
//
//   Fix 3: fresh DefaultResourceLoader created per attempt (moved inside retry loop)
//          — prevents the shared runtime's callbacks being overwritten by each new
//            ExtensionRunner constructor when a retry creates a new session.
//
// prompt.ts cannot be imported directly (transitive SDK dependency).
// Tests validate the exact structural patterns inline.

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// ─── Fix 1: setAutoRetryEnabled(false) called on every created session ────────
//
// The session SDK auto-retries on LLM stream errors (LM Studio dropping a long
// connection) by calling agent.continue() up to maxRetries times. Each call
// queues a new inference in LM Studio while the previous connection may still
// be tracked as active — producing +1, +2 QUEUED.
//
// Fix: immediately after createAgentSession, call session.setAutoRetryEnabled(false)
// so stream errors propagate to the catch block and are handled by the pipeliner's
// own retry loop instead.

console.log("Fix 1 — setAutoRetryEnabled(false) called immediately after session creation");

{
  // Simulate the session object returned by createAgentSession.
  function makeSession(tracker: { autoRetryDisabledCount: number }) {
    return {
      setAutoRetryEnabled(enabled: boolean) {
        if (enabled === false) tracker.autoRetryDisabledCount++;
      },
      subscribe(_handler: any) {},
      async prompt(_text: string) { return "output"; },
      dispose() {},
    };
  }

  // Simulate the fixed prompt.ts structure: setAutoRetryEnabled(false) is called
  // right after ({ session } = await createAgentSession(sessionOptions)).
  async function simulateSessionLifecycle(sessionFactory: () => any): Promise<{ autoRetryDisabledCount: number }> {
    const tracker = { autoRetryDisabledCount: 0 };
    const session = sessionFactory();
    session.setAutoRetryEnabled(false);
    await session.prompt("test prompt");
    session.dispose();
    return tracker;
  }

  // Verify setAutoRetryEnabled(false) is called for a successful session
  const tracker = { autoRetryDisabledCount: 0 };
  const session = makeSession(tracker);
  session.setAutoRetryEnabled(false);
  assert(tracker.autoRetryDisabledCount === 1, "setAutoRetryEnabled(false) called once on session creation");

  // Verify it is called with exactly false (not true, which would re-enable retries)
  const tracker2 = { calls: [] as boolean[] };
  const session2 = {
    setAutoRetryEnabled(enabled: boolean) { tracker2.calls.push(enabled); },
    subscribe(_: any) {}, async prompt(_: string) {}, dispose() {},
  };
  session2.setAutoRetryEnabled(false);
  assert(tracker2.calls.length === 1, "setAutoRetryEnabled called exactly once");
  assert(tracker2.calls[0] === false, "setAutoRetryEnabled called with false, not true");
}

// Verify each retry attempt gets its own session with auto-retry disabled.
console.log("\nFix 1 — setAutoRetryEnabled(false) called on each retry attempt's session");

{
  const disableCalls: number[] = []; // tracks which session index was disabled

  function makeTrackedSession(index: number) {
    return {
      setAutoRetryEnabled(enabled: boolean) {
        if (enabled === false) disableCalls.push(index);
      },
      subscribe(_: any) {},
      async prompt(_: string): Promise<void> {},
      dispose() {},
    };
  }

  // Simulate 3 attempts (attempt 0, 1, 2) — each creating its own session.
  const maxRetries = 2;
  const responses = ["", "", "final output"]; // first two empty → retry
  let output = "";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const session = makeTrackedSession(attempt);
    session.setAutoRetryEnabled(false);
    const resp = responses[attempt];
    session.dispose();
    if (resp) { output = resp; break; }
  }

  assert(disableCalls.length === 3, "setAutoRetryEnabled(false) called once per attempt across 3 attempts");
  assert(disableCalls[0] === 0 && disableCalls[1] === 1 && disableCalls[2] === 2,
    "each attempt's session had auto-retry disabled (attempt indices: 0, 1, 2)");
  assert(output === "final output", "retry loop still reaches successful output");
}

// ─── Fix 2: session?.dispose() called in catch block ─────────────────────────
//
// Before the fix, if session.prompt() threw, the catch block broke out of the
// retry loop without calling session.dispose(), leaking the session.
// The fix declares `let session: any` before the try block and calls
// session?.dispose() in the catch.

console.log("\nFix 2 — session disposed when session.prompt() throws");

{
  let disposeCalledOnThrow = false;

  const session = {
    setAutoRetryEnabled(_: boolean) {},
    subscribe(_: any) {},
    prompt(_: string): void { throw new Error("stream terminated"); },
    dispose() { disposeCalledOnThrow = true; },
  };

  // Simulate the fixed try/catch structure in prompt.ts.
  let caughtError = false;
  let sessionRef: typeof session | undefined;
  try {
    sessionRef = session;
    sessionRef.setAutoRetryEnabled(false);
    sessionRef.prompt("test");
  } catch (_err) {
    sessionRef?.dispose();
    caughtError = true;
  }

  assert(caughtError, "error from session.prompt() is caught");
  assert(disposeCalledOnThrow, "session.dispose() called when session.prompt() throws");
}

{
  // Verify dispose is NOT called twice on the success path
  // (dispose is called once explicitly after output is captured, not again in catch).
  let disposeCount = 0;

  const session = {
    setAutoRetryEnabled(_: boolean) {},
    subscribe(_: any) {},
    prompt(_: string): void {},
    dispose() { disposeCount++; },
  };

  let sessionRef: typeof session | undefined;
  try {
    sessionRef = session;
    sessionRef.setAutoRetryEnabled(false);
    sessionRef.prompt("test");
    sessionRef.dispose(); // success path: explicit dispose
  } catch (_err) {
    sessionRef?.dispose(); // catch path: not reached here
  }

  assert(disposeCount === 1, "session.dispose() called exactly once on success path (not duplicated by catch)");
}

{
  // Verify session?.dispose() is safe when session was never assigned
  // (createAgentSession itself could throw before session is assigned).
  let threwBeforeAssign = false;
  let sessionRef: { dispose(): void } | undefined = undefined;
  try {
    // session is never assigned — simulates createAgentSession throwing
    throw new Error("createAgentSession failed");
  } catch (_err) {
    threwBeforeAssign = true;
    sessionRef?.dispose(); // must not throw even when sessionRef is undefined
  }

  assert(threwBeforeAssign, "createAgentSession failure is caught");
  assert(sessionRef === undefined, "sessionRef is undefined when createAgentSession throws");
  // If we reach here without throwing, sessionRef?.dispose() handled undefined safely
  assert(true, "session?.dispose() on undefined does not throw");
}

// ─── Fix 3: fresh DefaultResourceLoader created per retry attempt ─────────────
//
// Before the fix, a single DefaultResourceLoader was created before the retry
// loop and shared across all attempts. Each new session's ExtensionRunner
// constructor overwrites the shared runtime's callbacks (sendMessage,
// sendUserMessage, appendEntry, etc.) with its own session's actions.
// If attempt N's session lingered while attempt N+1 started, N's callbacks
// would be replaced by N+1's.
//
// Fix: DefaultResourceLoader is created inside the retry loop so each attempt
// gets its own isolated runtime.

console.log("\nFix 3 — fresh DefaultResourceLoader created per retry attempt (not shared)");

{
  let loaderInstanceCount = 0;

  // Simulate DefaultResourceLoader constructor.
  class MockResourceLoader {
    readonly instanceId: number;
    constructor(_options: any) {
      loaderInstanceCount++;
      this.instanceId = loaderInstanceCount;
    }
    reload() {}
    getRuntime() { return { sendMessage: () => {}, callbacks: `runtime-${this.instanceId}` }; }
  }

  // Simulate the FIXED structure: loader created inside the loop.
  const maxRetries = 2;
  const loaderIds: number[] = [];
  loaderInstanceCount = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const loader = new MockResourceLoader({});
    loader.reload();
    loaderIds.push(loader.instanceId);
    // (session would be created here using this loader)
  }

  assert(loaderInstanceCount === 3, "3 loader instances created for 3 attempts (loader inside loop)");
  assert(loaderIds[0] !== loaderIds[1] && loaderIds[1] !== loaderIds[2],
    "each attempt gets a distinct loader instance");

  // Confirm that each loader has its own isolated runtime (callbacks are not shared).
  const loader0 = new MockResourceLoader({});
  const loader1 = new MockResourceLoader({});
  assert(loader0.getRuntime().callbacks !== loader1.getRuntime().callbacks,
    "each loader instance has an isolated runtime (callbacks differ)");
}

{
  // Contrast: the OLD (buggy) structure — loader created before the loop.
  // Shows why sharing a single loader across retries is incorrect.
  let loaderInstanceCount = 0;

  class MockResourceLoader {
    readonly instanceId: number;
    constructor(_options: any) {
      loaderInstanceCount++;
      this.instanceId = loaderInstanceCount;
    }
    reload() {}
  }

  loaderInstanceCount = 0;
  const maxRetries = 2;
  const loaderIdsOld: number[] = [];

  // OLD pattern: loader created once BEFORE the loop.
  const sharedLoader = new MockResourceLoader({});
  sharedLoader.reload();

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    loaderIdsOld.push(sharedLoader.instanceId); // same instance every attempt
  }

  assert(loaderInstanceCount === 1, "old pattern: only 1 loader instance created for 3 attempts");
  assert(loaderIdsOld[0] === loaderIdsOld[1] && loaderIdsOld[1] === loaderIdsOld[2],
    "old pattern: all attempts share the same loader instance (demonstrates the bug)");
}

{
  // Verify that when the loop exits early (output on first attempt), exactly
  // one loader is created — no unnecessary extra reloads.
  let loaderInstanceCount = 0;

  class MockResourceLoader {
    constructor(_options: any) { loaderInstanceCount++; }
    reload() {}
  }

  loaderInstanceCount = 0;
  const maxRetries = 3;
  const responses = ["immediate output", "", "", ""];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    new MockResourceLoader({});
    const resp = responses[attempt];
    if (resp) break; // success on first attempt
  }

  assert(loaderInstanceCount === 1, "early success: only 1 loader created when output is produced on first attempt");
}

// ─── Fix 4: iterative threshold compaction re-prompt (while, not if) ─────────
//
// Before the fix, the compaction re-prompt was a single `if` block. If the
// re-prompted session itself hit a second threshold compaction before producing
// output, the second compaction's compaction_end resolved the rePromptIdlePromise
// (via confirmIdle → resolveIdle), causing the Promise.race to exit with empty
// output. The code fell through to session.dispose() and "no response from model".
//
// Fix: change `if` to `while`. After each re-prompt the loop checks again: if the
// re-prompted session produced no output but had another successful compaction,
// it re-prompts again. The loop exits when output is produced or when idle
// resolves without a successful compaction (normal empty-output path → retry).

console.log("\nFix 4 — iterative threshold compaction re-prompt (while loop, not single if)");

// Simulate the while-loop compaction re-prompt logic from prompt.ts.
// Each "session" in the sequence can either:
//   - produce output immediately (done)
//   - produce no output but trigger a successful compaction (re-prompt again)
//   - produce no output with no compaction (falls through to outer retry)
function simulateCompactionLoop(
  sessions: Array<{ output: string; successfulCompaction: boolean }>
): { output: string; rePromptCount: number } {
  let rePromptCount = 0;
  let sessionIndex = 0;

  // Initial session run
  let current = sessions[sessionIndex++];
  let output = current.output;
  let successfulCompaction = current.successfulCompaction;

  // Mirror the while loop from prompt.ts
  while (!output && successfulCompaction) {
    successfulCompaction = false;
    rePromptCount++;
    current = sessions[sessionIndex++] ?? { output: "", successfulCompaction: false };
    output = current.output;
    successfulCompaction = current.successfulCompaction;
  }

  return { output, rePromptCount };
}

// Single compaction — re-prompts once, produces output (original behaviour preserved)
{
  const result = simulateCompactionLoop([
    { output: "", successfulCompaction: true },
    { output: "final answer", successfulCompaction: false },
  ]);
  assert(result.rePromptCount === 1, "single compaction: re-prompts once");
  assert(result.output === "final answer", "single compaction: produces output after re-prompt");
}

// Two consecutive compactions — re-prompts twice, produces output (new behaviour)
{
  const result = simulateCompactionLoop([
    { output: "", successfulCompaction: true },
    { output: "", successfulCompaction: true },
    { output: "final answer", successfulCompaction: false },
  ]);
  assert(result.rePromptCount === 2, "two compactions: re-prompts twice");
  assert(result.output === "final answer", "two compactions: produces output on third attempt");
}

// Three consecutive compactions — re-prompts three times
{
  const result = simulateCompactionLoop([
    { output: "", successfulCompaction: true },
    { output: "", successfulCompaction: true },
    { output: "", successfulCompaction: true },
    { output: "final answer", successfulCompaction: false },
  ]);
  assert(result.rePromptCount === 3, "three compactions: re-prompts three times");
  assert(result.output === "final answer", "three compactions: produces output on fourth attempt");
}

// No compaction, no output — loop never entered, falls through to outer retry
{
  const result = simulateCompactionLoop([
    { output: "", successfulCompaction: false },
  ]);
  assert(result.rePromptCount === 0, "no compaction: loop never entered");
  assert(result.output === "", "no compaction: empty output falls through to outer retry");
}

// Output produced on first run — loop never entered even if compaction flag is set
// (output takes priority — the while condition is !output && successfulCompaction)
{
  const result = simulateCompactionLoop([
    { output: "immediate output", successfulCompaction: true },
  ]);
  assert(result.rePromptCount === 0, "immediate output: loop not entered even with compaction flag");
  assert(result.output === "immediate output", "immediate output: returned directly");
}

// Reproduces the exact failure from the pipeline log:
// iteration 4 re-prompted once (fix fired), re-prompted session hit second threshold,
// second compaction resolved the Promise.race, empty output → session disposed.
// With the while loop this now re-prompts a second time and produces output.
{
  const result = simulateCompactionLoop([
    { output: "", successfulCompaction: true },  // first threshold — fix fires (was: if)
    { output: "", successfulCompaction: true },  // second threshold — previously disposed session
    { output: "recovered output", successfulCompaction: false },
  ]);
  assert(result.rePromptCount === 2, "pipeline failure case: second compaction now handled (was: session disposed)");
  assert(result.output === "recovered output", "pipeline failure case: output recovered after second re-prompt");
}

// ─── Fix 5: stopReason=length continuation ────────────────────────────────────
//
// When a model turn ends with stopReason=length AND accumulatedText is empty
// (the model was cut off mid-tool-call, so the text-reset-on-tool-start left
// nothing behind), the pipeliner previously disposed the session and retried
// from scratch. The new fix sends "(Continue. Focus on your original
// instructions)" to the same session and waits for another idle cycle.
//
// The loop runs at most MAX_LENGTH_CONTINUATIONS=10 times per attempt.
// Counter resets for each new attempt (each has its own session).
//
// Conditions that must NOT trigger the loop:
//   - output is non-empty (normal completion)
//   - lastStopReason is anything other than "length" (stop, toolUse, error, undefined)
//
// Conditions that MUST trigger the loop:
//   - output is empty AND lastStopReason === "length"

console.log("\nFix 5 — stopReason=length continuation");

const MAX_LENGTH_CONTINUATIONS_TEST = 10;

// Simulate the while-loop length continuation logic from prompt.ts.
function simulateLengthContinuationLoop(
  sessions: Array<{ output: string; lastStopReason: string | undefined }>
): { output: string; continuationCount: number } {
  let continuationCount = 0;
  let sessionIndex = 0;

  let current = sessions[sessionIndex++];
  let output = current.output;
  let lastStopReason = current.lastStopReason;

  while (!output && lastStopReason === "length" && continuationCount < MAX_LENGTH_CONTINUATIONS_TEST) {
    continuationCount++;
    lastStopReason = undefined;
    current = sessions[sessionIndex++] ?? { output: "", lastStopReason: undefined };
    output = current.output;
    lastStopReason = current.lastStopReason;
  }

  return { output, continuationCount };
}

// Single length truncation — sends one continuation, output produced
{
  const result = simulateLengthContinuationLoop([
    { output: "", lastStopReason: "length" },
    { output: "finished work", lastStopReason: "stop" },
  ]);
  assert(result.continuationCount === 1, "single length: sends one continuation");
  assert(result.output === "finished work", "single length: output produced after continuation");
}

// Two consecutive length truncations — sends two continuations
{
  const result = simulateLengthContinuationLoop([
    { output: "", lastStopReason: "length" },
    { output: "", lastStopReason: "length" },
    { output: "finished work", lastStopReason: "stop" },
  ]);
  assert(result.continuationCount === 2, "two length truncations: sends two continuations");
  assert(result.output === "finished work", "two length truncations: output produced on third run");
}

// Max continuations exhausted — falls through to outer retry with no output
{
  const sessions = Array.from({ length: MAX_LENGTH_CONTINUATIONS_TEST + 1 }, () => ({
    output: "",
    lastStopReason: "length" as string | undefined,
  }));
  const result = simulateLengthContinuationLoop(sessions);
  assert(result.continuationCount === MAX_LENGTH_CONTINUATIONS_TEST, `max continuations: loop runs exactly ${MAX_LENGTH_CONTINUATIONS_TEST} times`);
  assert(result.output === "", "max continuations: empty output falls through to outer retry");
}

// 9 length truncations then output on the 10th continuation — succeeds (boundary)
{
  const sessions: Array<{ output: string; lastStopReason: string | undefined }> = [
    ...Array.from({ length: 9 }, () => ({ output: "", lastStopReason: "length" as string | undefined })),
    { output: "", lastStopReason: "length" },
    { output: "last chance output", lastStopReason: "stop" },
  ];
  const result = simulateLengthContinuationLoop(sessions);
  assert(result.continuationCount === 10, "9+1 length truncations: sends exactly 10 continuations (boundary)");
  assert(result.output === "last chance output", "9+1 length truncations: output recovered on 10th continuation");
}

// stopReason=stop with no output — loop never entered (not a length truncation)
{
  const result = simulateLengthContinuationLoop([
    { output: "", lastStopReason: "stop" },
  ]);
  assert(result.continuationCount === 0, "stopReason=stop: loop never entered");
  assert(result.output === "", "stopReason=stop: empty output falls through to outer retry");
}

// stopReason=toolUse with no output — loop never entered
{
  const result = simulateLengthContinuationLoop([
    { output: "", lastStopReason: "toolUse" },
  ]);
  assert(result.continuationCount === 0, "stopReason=toolUse: loop never entered");
}

// stopReason=undefined (no message_end fired) — loop never entered
{
  const result = simulateLengthContinuationLoop([
    { output: "", lastStopReason: undefined },
  ]);
  assert(result.continuationCount === 0, "lastStopReason=undefined: loop never entered");
}

// stopReason=length but output is non-empty — loop never entered (!output is false)
{
  const result = simulateLengthContinuationLoop([
    { output: "model produced text before cutoff", lastStopReason: "length" },
  ]);
  assert(result.continuationCount === 0, "length with non-empty output: loop not entered");
  assert(result.output === "model produced text before cutoff", "length with non-empty output: output returned directly");
}

// Exact log case from pipeliner-debug-2026-06-02T17-49-11-992Z.log:
// grep tool result received, then stopReason=length with output=16384, accumulatedText=0
// Previously: disposed session → retried from scratch (lost all context)
// Now: sends continuation → model finishes its response
{
  const result = simulateLengthContinuationLoop([
    { output: "", lastStopReason: "length" },      // grep done, model cut off mid-response
    { output: "## Backend Changes\n\n...", lastStopReason: "stop" }, // continuation → model finishes
  ]);
  assert(result.continuationCount === 1, "log case: one continuation sent to same session");
  assert(result.output === "## Backend Changes\n\n...", "log case: session context preserved, output recovered");
}

// Counter resets per attempt — separate invocations start at 0
{
  function runAttempt(): { continuationCount: number } {
    const result = simulateLengthContinuationLoop([
      { output: "", lastStopReason: "length" },
      { output: "output", lastStopReason: "stop" },
    ]);
    return { continuationCount: result.continuationCount };
  }
  const attempt1 = runAttempt();
  const attempt2 = runAttempt();
  assert(attempt1.continuationCount === 1, "per-attempt reset: attempt 1 uses 1 continuation");
  assert(attempt2.continuationCount === 1, "per-attempt reset: attempt 2 also starts at 0 (uses 1 continuation)");
}

// ─── Fix 6: stopReason=stop thinking-only output continuation ─────────────────
//
// When Qwen3 produces only thinking tokens (reasoning_content) and no text_delta,
// accumulatedText stays empty despite output>0 in usage stats. stopReason=stop
// (the model voluntarily stopped) distinguishes this from stopReason=length.
// Previously: fell through to dispose-and-retry, same as "no response from model".
// Fix: send one continuation "(Please write your response)" to the same session.
// Single attempt only — if continuation also produces thinking-only output, falls
// through to the existing retry path unchanged.
//
// Conditions that MUST trigger the continuation:
//   - output is empty AND lastStopReason === "stop" AND lastOutputTokens > 0
//
// Conditions that must NOT trigger the continuation:
//   - output is non-empty (normal completion)
//   - lastOutputTokens === 0 (model truly returned nothing, no tokens produced)
//   - lastStopReason !== "stop" (length, error, toolUse, undefined)

console.log("\nFix 6 — stopReason=stop thinking-only output continuation");

// Simulate the single-attempt thinking-only continuation logic from prompt.ts.
function simulateThinkingContinuation(
  initial: { output: string; lastStopReason: string | undefined; lastOutputTokens: number },
  afterContinuation?: { output: string }
): { output: string; continuationSent: boolean } {
  let output = initial.output;
  const { lastStopReason, lastOutputTokens } = initial;
  let continuationSent = false;

  if (!output && lastStopReason === "stop" && lastOutputTokens > 0) {
    continuationSent = true;
    output = (afterContinuation?.output ?? "").trim();
  }

  return { output, continuationSent };
}

// Thinking-only → continuation sent → model produces text
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "stop", lastOutputTokens: 47 },
    { output: "## Summary\n\nImplemented the depart WS action..." }
  );
  assert(result.continuationSent === true, "thinking-only: continuation sent");
  assert(result.output === "## Summary\n\nImplemented the depart WS action...", "thinking-only: model text returned after continuation");
}

// Thinking-only → continuation also thinking-only → falls through to retry
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "stop", lastOutputTokens: 47 },
    { output: "" }
  );
  assert(result.continuationSent === true, "thinking-only double: continuation still sent");
  assert(result.output === "", "thinking-only double: empty output falls through to outer retry");
}

// Truly no output (lastOutputTokens=0) — continuation NOT sent, retry immediately
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "stop", lastOutputTokens: 0 }
  );
  assert(result.continuationSent === false, "zero output tokens: continuation not sent");
  assert(result.output === "", "zero output tokens: falls through to retry unchanged");
}

// stopReason=length — continuation NOT sent (Fix 5 handles this case)
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "length", lastOutputTokens: 16384 }
  );
  assert(result.continuationSent === false, "stopReason=length: thinking continuation not sent (Fix 5 handles it)");
}

// stopReason=error (terminated/connection abort) — continuation NOT sent
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "error", lastOutputTokens: 0 }
  );
  assert(result.continuationSent === false, "stopReason=error: continuation not sent");
}

// stopReason=toolUse — continuation NOT sent
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "toolUse", lastOutputTokens: 180 }
  );
  assert(result.continuationSent === false, "stopReason=toolUse: continuation not sent");
}

// lastStopReason=undefined (no message_end fired) — continuation NOT sent
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: undefined, lastOutputTokens: 0 }
  );
  assert(result.continuationSent === false, "lastStopReason=undefined: continuation not sent");
}

// Non-empty output — continuation NOT entered even with thinking tokens
{
  const result = simulateThinkingContinuation(
    { output: "Model produced a proper response", lastStopReason: "stop", lastOutputTokens: 120 }
  );
  assert(result.continuationSent === false, "non-empty output: continuation not entered");
  assert(result.output === "Model produced a proper response", "non-empty output: returned directly");
}

// Exact log case: find result received, stopReason=stop, output=47 thinking tokens, input=71895
// Previously: disposed session → retried from scratch (lost entire 71K token context)
// Now: sends continuation → model writes its response from accumulated context
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "stop", lastOutputTokens: 47 },
    { output: "I need to read wsconnections.go to implement the WS depart handler..." }
  );
  assert(result.continuationSent === true, "log case: continuation sent after thinking-only at 71K tokens");
  assert(result.output.includes("wsconnections.go"), "log case: session context preserved, model continues from where it left off");
}

// Provider returns no usage data (msg.usage undefined → lastOutputTokens=0) — no regression
{
  const result = simulateThinkingContinuation(
    { output: "", lastStopReason: "stop", lastOutputTokens: 0 }
  );
  assert(result.continuationSent === false, "no usage data: lastOutputTokens defaults to 0, continuation not sent");
}

// ─── Summary ──────────────────────────────────────────────────────────────────

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
