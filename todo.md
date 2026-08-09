# Pipeliner Extension — Open Issues

---

## B-01 — Prompt step: context overflow aborts compaction and restarts from scratch

### Status
Open — not yet implemented.

### One-line summary
When a prompt step's context exceeds the model's limit, the Pi SDK fires compaction automatically, but the pipeliner immediately aborts it and retries the entire step in a brand-new session — discarding all prior context and forcing the agent to re-read every file from scratch.

---

### Background: how Pi's session compaction is supposed to work

Pi's `AgentSession` has built-in overflow recovery (`_checkCompaction` in `agent-session.js`). When the last assistant message has `stopReason=error` and the error is a context-length overflow:

1. The error message is stripped from agent state.
2. `_runAutoCompaction("overflow", true)` is called:
   - Emits `compaction_start: reason=overflow`.
   - Calls the LLM to summarise the oldest messages (keeping the most recent ~20 000 tokens verbatim).
   - Appends a `compaction` entry to the session manager.
   - Rebuilds `agent.state.messages` from the compacted history.
   - Emits `compaction_end: reason=overflow, willRetry=true`.
   - After 100 ms calls `agent.continue()` — the agent picks up where it left off, now within context limits.
3. This can repeat if the continued run overflows again.

`SessionManager.inMemory()` fully supports this — all entries get UUIDs and `appendCompaction` works in memory.

The session's `setAutoRetryEnabled(false)` call (used by the pipeliner to prevent rate-limit cascades) does **not** disable compaction; they are independent mechanisms.

---

### What the pipeliner does instead (the bug)

In `executor/prompt.ts`, after `session.prompt()` resolves:

```typescript
// lines 246-250 (current, broken)
await new Promise<void>((r) => setTimeout(r, 0));  // yield one macrotask
session.abortCompaction();                          // ← kills the compaction
session.dispose();
```

The comment even explains the intent: *"Yield one macrotask tick so the async agent_end event handler can run and set up its compaction AbortController, then cancel it before the HTTP call fires."*

This was added to prevent `agent.continue()` from cascading requests to LM Studio when the auto-retry feature was still enabled. But it kills overflow recovery as collateral damage.

---

### Exact event sequence

```
[20:38:12.480Z]  [session] assistant message_end: stopReason=error input=0 output=0
                           error="Context length exceeded"
[20:38:12.480Z]  [session] agent_end: accumulatedText.length=0
```

At this point `session.prompt()` resolves and pipeliner code runs synchronously:

```
output = accumulatedText.trim()   → ""
setTimeout(0)                     → macrotask scheduled
```

While waiting for that macrotask, microtasks fire — the SDK's `_processAgentEvent(agent_end)` runs:

```
[20:38:12.481Z]  [session] compaction_start: reason=overflow
                           compact() LLM HTTP call begins (in microtask)
```

Then the macrotask fires:

```
session.abortCompaction()         → AbortController.abort() cancels the HTTP call
session.dispose()
```

Result: `output = ""` → outer retry loop creates a **brand-new** `inMemory()` session with zero history. The next session log entry confirms it:

```
[20:39:35.503Z]  [session] assistant message_end: input=9753 output=213 total=9966
```

`9 753` is the initial system-prompt size — identical to the very first turn of the original session (line 61 of the log). The agent is starting completely fresh and re-reads all the same files.

---

### Why this matters

- The backend developer had been running for **33 minutes**, writing ~15 files and fixing multiple test failures.
- After the reset, it re-reads the same files for 15+ minutes before producing meaningful work again.
- If the task is long enough, every subsequent attempt will also overflow, creating an infinite loop of 33-minute attempts that never complete.
- The compaction mechanism would have preserved a summary of completed work plus the most recent ~20 000 tokens of actual code, allowing the session to continue cleanly.

---

### The fix

**File to change:** `.pi/extensions/pipeliner/executor/prompt.ts`

**Change:** Replace the `setTimeout(0) + abortCompaction + dispose` block with an **idle-wait pattern** that waits for the session to become truly idle — including after any number of compaction + continuation cycles.

#### Idle detection design

Track four session events to determine when the session is done:

| Event | Effect on idle state |
|---|---|
| `agent_start` | Agent is running — cancel any pending idle timer, not idle |
| `agent_end` | Agent run finished — start 300 ms confirmation timer |
| `compaction_start` | Compaction in flight — cancel any pending idle timer, not idle |
| `compaction_end` | Compaction done — start 300 ms confirmation timer |

The **300 ms confirmation timer** resolves the race condition between `agent_end` and `compaction_start`:
- `agent_end` fires → subscriber sees it → starts 300 ms timer.
- `compaction_start` fires a few microtasks later (still inside the same `_processAgentEvent` invocation, before any macrotask can run) → timer is cancelled before it fires.
- If no `compaction_start` arrives within 300 ms, the session is genuinely idle.

When `compaction_end` fires with `willRetry=true`, the SDK calls `agent.continue()` after 100 ms. That fires `agent_start`, which cancels the 300 ms timer. The cycle repeats until `agent_end` produces no further compaction.

When `compaction_end` fires with `willRetry=false` (compaction failed or `_overflowRecoveryAttempted` guard triggered), no `agent_start` arrives, so the 300 ms timer fires, idle resolves, output is empty, and the outer retry loop creates a new session.

**Do not remove `session.setAutoRetryEnabled(false)`.** That controls rate-limit auto-retry (a separate code path) and the cascade concern there is still valid. Compaction is entirely independent of it.

---

#### Complete code: BEFORE (current, broken) — lines 157–276 of `prompt.ts`

```typescript
  const maxRetries = step.retry ?? 3;
  let output = "";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      if (isDebug) {
        debugLog(`Prompt "${step.id}" retry ${attempt}/${maxRetries} (model returned no response on attempt ${attempt})`);
      }
      await new Promise<void>((r) => setTimeout(r, 10_000));
    }

    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      systemPromptOverride: (base) => base ?? " ",
    });
    await resourceLoader.reload();

    let session: any;
    try {
      const sessionOptions: CreateAgentSessionOptions = {
        sessionManager: SessionManager.inMemory(),
        model,
        cwd: process.cwd(),
        resourceLoader,
      };
      if (step.tools && step.tools.length > 0) {
        sessionOptions.tools = step.tools;
      }
      ({ session } = await createAgentSession(sessionOptions));

      // Disable session-level auto-retry: the pipeliner owns the retry loop.
      // Session auto-retry sends agent.continue() to LM Studio before the
      // previous connection closes, causing cascading queued sessions (+N QUEUED).
      session.setAutoRetryEnabled(false);

      // Collect streaming text via events (non-blocking, TUI-safe).
      // Reset on every tool call so only the text after the final tool call
      // is captured — discarding the model's intermediate reasoning.
      let accumulatedText = "";
      session.subscribe((event: any) => {
        if (event.type === "tool_execution_start") {
          accumulatedText = "";
          if (isDebug) {
            const raw = JSON.stringify(event.args);
            const args = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
            debugLog(`  [tool] → ${event.toolName}(${args})`);
          }
        } else if (event.type === "tool_execution_end") {
          if (isDebug) {
            const raw = JSON.stringify(event.result);
            const result = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
            debugLog(`  [tool] ← ${event.toolName}${event.isError ? " [error]" : ""} ${result}`);
          }
        } else if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          accumulatedText += event.assistantMessageEvent.delta;
        } else if (isDebug && event.type === "message_end" && event.message?.role === "assistant") {
          const msg = event.message;
          const usage = msg.usage
            ? `input=${msg.usage.input} output=${msg.usage.output} total=${msg.usage.input + msg.usage.output}`
            : "usage=unknown";
          const err = msg.errorMessage ? ` error="${msg.errorMessage}"` : "";
          debugLog(`  [session] assistant message_end: stopReason=${msg.stopReason} ${usage}${err}`);
        } else if (isDebug && event.type === "agent_end") {
          debugLog(`  [session] agent_end: accumulatedText.length=${accumulatedText.length}`);
        } else if (isDebug && event.type === "compaction_start") {
          debugLog(`  [session] compaction_start: reason=${event.reason}`);
        } else if (isDebug && event.type === "compaction_end") {
          const aborted = event.aborted ? " aborted" : "";
          const retry = event.willRetry ? " willRetry=true" : "";
          const err = event.errorMessage ? ` error="${event.errorMessage}"` : "";
          debugLog(`  [session] compaction_end: reason=${event.reason}${aborted}${retry}${err}`);
        } else if (isDebug && event.type === "auto_retry_start") {
          debugLog(`  [session] auto_retry_start: attempt=${event.attempt}`);
        } else if (isDebug && event.type === "auto_retry_end") {
          debugLog(`  [session] auto_retry_end: attempt=${event.attempt} success=${event.success}`);
        }
      });

      // Send prompt and wait for completion (proper SDK method)
      if (isGitUnlocked) fs.writeFileSync(GIT_UNLOCK_FILE, "1");
      try {
        await session.prompt(promptUsed.trim());
      } finally {
        if (isGitUnlocked && fs.existsSync(GIT_UNLOCK_FILE)) fs.unlinkSync(GIT_UNLOCK_FILE);
      }

      output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");

      // Yield one macrotask tick so the async agent_end event handler can run and set
      // up its compaction AbortController, then cancel it before the HTTP call fires.
      await new Promise<void>((r) => setTimeout(r, 0));
      session.abortCompaction();   // ← THE BUG: kills the compaction LLM call
      session.dispose();

      if (output) {
        if (attempt > 0 && isDebug) {
          debugLog(`Prompt "${step.id}" succeeded on retry ${attempt}/${maxRetries}`);
        }
        break;
      }

      // No response — retry if attempts remain, otherwise return modelFailed
      if (isDebug) {
        debugLog(`Prompt "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: no response from model`);
      }
      if (attempt === maxRetries) {
        return { output: "(no response from model)", modelFailed: true, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
      }
    } catch (err) {
      await new Promise<void>((r) => setTimeout(r, 0));
      session?.abortCompaction?.();   // ← also here
      session?.dispose();
      const errMsg = err instanceof Error ? err.message : String(err);
      output = `(model error: ${errMsg})`;
      break; // Don't retry on session errors
    }
  }

  return { output, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
```

---

#### Complete code: AFTER (fixed) — full replacement for lines 157–276

```typescript
  const maxRetries = step.retry ?? 3;
  let output = "";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      if (isDebug) {
        debugLog(`Prompt "${step.id}" retry ${attempt}/${maxRetries} (model returned no response on attempt ${attempt})`);
      }
      await new Promise<void>((r) => setTimeout(r, 10_000));
    }

    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      systemPromptOverride: (base) => base ?? " ",
    });
    await resourceLoader.reload();

    let session: any;
    try {
      const sessionOptions: CreateAgentSessionOptions = {
        sessionManager: SessionManager.inMemory(),
        model,
        cwd: process.cwd(),
        resourceLoader,
      };
      if (step.tools && step.tools.length > 0) {
        sessionOptions.tools = step.tools;
      }
      ({ session } = await createAgentSession(sessionOptions));

      // Disable session-level auto-retry: the pipeliner owns the retry loop.
      // Session auto-retry sends agent.continue() to LM Studio before the
      // previous connection closes, causing cascading queued sessions (+N QUEUED).
      // NOTE: this does NOT affect compaction — compaction is a separate code path.
      session.setAutoRetryEnabled(false);

      // Idle tracking: resolve idlePromise only after the session is fully quiet —
      // no agent run in flight AND no compaction in flight — confirmed for 300 ms.
      // The 300 ms window handles the race where compaction_start fires in a microtask
      // immediately after agent_end (before any macrotask). Without the window, we
      // would falsely declare idle and dispose the session mid-compaction.
      let isAgentRunning = false;
      let isCompactionRunning = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let resolveIdle!: () => void;
      const idlePromise = new Promise<void>((resolve) => { resolveIdle = resolve; });

      const confirmIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        if (!isAgentRunning && !isCompactionRunning) {
          idleTimer = setTimeout(() => {
            if (!isAgentRunning && !isCompactionRunning) resolveIdle();
          }, 300);
        }
      };

      // Collect streaming text via events (non-blocking, TUI-safe).
      // Reset on every tool call so only the text after the final tool call
      // is captured — discarding the model's intermediate reasoning.
      let accumulatedText = "";
      session.subscribe((event: any) => {
        // --- idle state machine ---
        if (event.type === "agent_start") {
          isAgentRunning = true;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
        } else if (event.type === "agent_end") {
          isAgentRunning = false;
          // Start 300 ms window. compaction_start (if imminent) will cancel it.
          confirmIdle();
        } else if (event.type === "compaction_start") {
          isCompactionRunning = true;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
        } else if (event.type === "compaction_end") {
          isCompactionRunning = false;
          // If willRetry=true, agent.continue() fires in ~100 ms → agent_start cancels this.
          // If willRetry=false (failed compaction), this 300 ms timer will resolve idle.
          confirmIdle();
        }

        // --- output capture and debug logging (unchanged) ---
        if (event.type === "tool_execution_start") {
          accumulatedText = "";
          if (isDebug) {
            const raw = JSON.stringify(event.args);
            const args = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
            debugLog(`  [tool] → ${event.toolName}(${args})`);
          }
        } else if (event.type === "tool_execution_end") {
          if (isDebug) {
            const raw = JSON.stringify(event.result);
            const result = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
            debugLog(`  [tool] ← ${event.toolName}${event.isError ? " [error]" : ""} ${result}`);
          }
        } else if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          accumulatedText += event.assistantMessageEvent.delta;
        } else if (isDebug && event.type === "message_end" && event.message?.role === "assistant") {
          const msg = event.message;
          const usage = msg.usage
            ? `input=${msg.usage.input} output=${msg.usage.output} total=${msg.usage.input + msg.usage.output}`
            : "usage=unknown";
          const err = msg.errorMessage ? ` error="${msg.errorMessage}"` : "";
          debugLog(`  [session] assistant message_end: stopReason=${msg.stopReason} ${usage}${err}`);
        } else if (isDebug && event.type === "agent_end") {
          debugLog(`  [session] agent_end: accumulatedText.length=${accumulatedText.length}`);
        } else if (isDebug && event.type === "compaction_start") {
          debugLog(`  [session] compaction_start: reason=${event.reason}`);
        } else if (isDebug && event.type === "compaction_end") {
          const aborted = event.aborted ? " aborted" : "";
          const retry = event.willRetry ? " willRetry=true" : "";
          const err = event.errorMessage ? ` error="${event.errorMessage}"` : "";
          debugLog(`  [session] compaction_end: reason=${event.reason}${aborted}${retry}${err}`);
        } else if (isDebug && event.type === "auto_retry_start") {
          debugLog(`  [session] auto_retry_start: attempt=${event.attempt}`);
        } else if (isDebug && event.type === "auto_retry_end") {
          debugLog(`  [session] auto_retry_end: attempt=${event.attempt} success=${event.success}`);
        }
      });

      // Send prompt and wait for completion (proper SDK method)
      if (isGitUnlocked) fs.writeFileSync(GIT_UNLOCK_FILE, "1");
      try {
        await session.prompt(promptUsed.trim());
      } finally {
        if (isGitUnlocked && fs.existsSync(GIT_UNLOCK_FILE)) fs.unlinkSync(GIT_UNLOCK_FILE);
      }

      // Wait for the full cycle: prompt → (overflow → compact → continue)* → idle.
      // session.prompt() resolves as soon as the first agent run ends, which is BEFORE
      // compaction runs (compaction fires in a microtask queued inside _processAgentEvent).
      // We must stay here until the idle state machine confirms everything has settled.
      // Hard cap: 2 hours. The outer retry loop handles true "no response" failures.
      const MAX_WAIT_MS = 2 * 60 * 60 * 1000;
      await Promise.race([
        idlePromise,
        new Promise<void>((r) => setTimeout(r, MAX_WAIT_MS)),
      ]);
      if (idleTimer) clearTimeout(idleTimer);

      output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");
      // Session is already idle — no abortCompaction needed.
      session.dispose();

      if (output) {
        if (attempt > 0 && isDebug) {
          debugLog(`Prompt "${step.id}" succeeded on retry ${attempt}/${maxRetries}`);
        }
        break;
      }

      // No response after full cycle — retry outer loop
      if (isDebug) {
        debugLog(`Prompt "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: no response from model`);
      }
      if (attempt === maxRetries) {
        return { output: "(no response from model)", modelFailed: true, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
      }
    } catch (err) {
      // session.dispose() is enough — no abortCompaction needed on error paths.
      session?.dispose();
      const errMsg = err instanceof Error ? err.message : String(err);
      output = `(model error: ${errMsg})`;
      break; // Don't retry on session errors
    }
  }

  return { output, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
```

**Summary of changes from BEFORE to AFTER:**
- Added `isAgentRunning`, `isCompactionRunning`, `idleTimer`, `resolveIdle`, `idlePromise`, `confirmIdle()` — the idle state machine.
- Added four event-type branches at the top of the subscriber (`agent_start`, `agent_end`, `compaction_start`, `compaction_end`) that drive the state machine.
- Replaced the three lines `setTimeout(0)` + `abortCompaction()` + `dispose()` with `Promise.race([idlePromise, timeout])` + `dispose()`.
- Removed `abortCompaction` from the `catch` block.
- No other changes — all existing tool/debug/output logic is identical.

---

### Scenario table

| Scenario | Before fix | After fix |
|---|---|---|
| Normal run — model fits in context | Works: prompt → output → 300 ms idle → done | Same; 300 ms overhead is negligible |
| Single overflow | Broken: compact aborted → fresh 9 753-token session | Fixed: compact → `agent.continue()` → more work → idle |
| Multiple overflows (very long task) | Broken: every attempt restarts fresh | Fixed: each overflow compacts and continues in same session |
| Model returns nothing (not overflow, e.g. model down) | Works: outer retry fires | Works: 300 ms idle → empty output → outer retry |
| Compaction LLM call itself fails | N/A (was aborted) | `compaction_end` (no willRetry) → 300 ms idle → empty output → outer retry |
| `_overflowRecoveryAttempted` guard fires (two successive overflows) | N/A | `compaction_end` (no willRetry) → 300 ms idle → empty output → outer retry |

---

### Why `session.prompt()` resolves before compaction finishes

This is not obvious and is the core of the bug. Step by step:

1. `session.prompt(text)` calls `agent.prompt(messages)` then `waitForRetry()`.
2. `waitForRetry()` only waits for a `_retryPromise`, which is created only for **retryable errors** (rate limit, server overload) — NOT for context overflow. So it returns immediately on overflow.
3. `session.prompt()` resolves back to `executePrompt`.
4. `_processAgentEvent(agent_end)` is queued as a **microtask** (via `_agentEventQueue.then(...)`).
5. When the pipeliner's `await new Promise((r) => setTimeout(r, 0))` suspends, microtasks run first:
   - `_processAgentEvent(agent_end)` executes → `_resolveRetry()` (noop) → `await _checkCompaction(msg)` → `_runAutoCompaction("overflow", true)` → `this._emit({ type: "compaction_start", ... })` → `compact()` HTTP call starts.
6. Only then does the macrotask (the `setTimeout(0)` callback) fire → `abortCompaction()` cancels the HTTP call.

This is why a simple "yield one tick" approach does not work — you need to wait for the full async compaction + continuation cycle.

---

### SDK internals referenced (Pi 0.73.1)

| File | Line(s) | Relevance |
|---|---|---|
| `dist/core/agent-session.js` | ~1383–1453 | `_checkCompaction`: detects overflow, calls `_runAutoCompaction` |
| `dist/core/agent-session.js` | ~1457–1611 | `_runAutoCompaction`: emits events, calls `compact()`, then `agent.continue()` |
| `dist/core/agent-session.js` | ~815–816 | `session.prompt()` → `agent.prompt()` + `waitForRetry()` |
| `dist/core/agent-session.js` | ~2031–2036 | `waitForRetry()`: returns immediately if `_retryPromise` is undefined |
| `dist/core/agent-session.js` | ~252–266 | `_createRetryPromiseForAgentEnd`: creates promise only for retryable errors, not overflow |
| `dist/core/compaction/compaction.js` | ~481–543 | `prepareCompaction`: works with `inMemory()` sessions as long as entries have IDs |
| `dist/core/session-manager.js` | ~1035–1036 | `SessionManager.inMemory()`: fully supports `appendCompaction` |

---

### How to test

#### Manual smoke test

1. Set the Qwen model's context window to a very small value in `~/.pi/agent/settings.json` (e.g. `"contextWindow": 8192`) or use a prompt that is known to produce a long session.
2. Run a pipeline with a prompt step that will exceed that limit.
3. **Before fix:** confirm the log shows `compaction_start` followed immediately by a new attempt with `input` equal to the initial system-prompt token count.
4. **After fix:** confirm the log shows `compaction_start` → `compaction_end: willRetry=true` → second `agent_start` → eventual `agent_end` with non-zero `accumulatedText`, and no outer retry restart.

#### Unit test additions (`tests/session-fixes.test.ts` or a new `tests/compaction-recovery.test.ts`)

The event-driven idle logic is pure state tracking and can be tested by replaying event sequences.

**Test 1 — Normal completion (no compaction):**
Emit: `agent_start` → `agent_end`. Expect idle to resolve within 400 ms. Output should equal accumulated text.

**Test 2 — Single overflow with successful compaction:**
Emit: `agent_start` → `agent_end` (overflow, empty text) → `compaction_start` → `compaction_end (willRetry=true)` → `agent_start` → (text deltas) → `agent_end`. Expect idle to resolve after the second `agent_end` + 300 ms. Output should equal the text from the second run.

**Test 3 — Two overflows:**
Same as Test 2 but insert a second `agent_end (overflow)` → `compaction_start` → `compaction_end (willRetry=true)` → `agent_start` cycle before the final `agent_end` with text. Idle should resolve only after the third `agent_end`.

**Test 4 — Compaction fails (no willRetry):**
Emit: `agent_start` → `agent_end` (overflow) → `compaction_start` → `compaction_end (willRetry=false, errorMessage="...")`. Expect idle to resolve 300 ms after `compaction_end`. Output should be empty, triggering the outer retry.

**Test 5 — `_overflowRecoveryAttempted` guard (SDK limits compaction to one attempt):**
Emit two successive overflows. The second `compaction_end` will have `willRetry=false` and `errorMessage`. Idle resolves; outer retry fires. Same as Test 4.

**Test 6 — Idle timer cancellation race:**
Emit `agent_end` then `compaction_start` within 50 ms (simulating the microtask sequence). Verify that idle does NOT resolve at 300 ms after `agent_end`, and DOES resolve at 300 ms after the eventual `compaction_end`.

---

### Files to change

| File | Change |
|---|---|
| `executor/prompt.ts` | Replace lines 193–273 as shown above |
| `tests/session-fixes.test.ts` (or new file) | Add Tests 1–6 |

No changes needed to `executor/loop.ts`, `pipeline/types.ts`, `pipeline/parser.ts`, or any pipeline JSON files.

---

## F-03 — Pipeline stop via `/pipe-stop` command and sentinel file

Allow the user to gracefully stop a running pipeline mid-execution by invoking `/pipe-stop` in a separate prompt while `/pipe` is running.

**Mechanism:** Sentinel file at `.pi/pipeline.stop`. `/pipe-stop` creates it; the executor checks for it at the start of each top-level step and between loop iterations, deletes it, and exits with `stoppedBecause: "user_requested"`. If no pipeline is running, `/pipe-stop` notifies the user and does nothing. On `/pipe` start, any leftover sentinel is deleted.

**New command** (`index.ts`):
```typescript
pi.registerCommand("pipe-stop", {
  description: "Request a graceful stop of the currently running pipeline",
  handler: async (args, ctx) => {
    const stopFile = `${process.cwd()}/.pi/pipeline.stop`;
    fs.writeFileSync(stopFile, "");
    ctx.ui.notify("Stop requested — pipeline will halt after the current step.", "info");
  }
});
```

**Report when stopped:**
```
*** PIPELINE STOPPED BY USER ***
Stopped after step: <last-completed-step-id>
```

---

## Improvement Suggestions

---

### S-01 — Nested loop: doc, report, and test gaps

Parse-time structural validation now works. Three gaps remain:

**b. Variable scoping documentation** — nested loops share `parentVariables` with the outer loop; a child's output is immediately visible to subsequent outer children. Undocumented and surprising.

**c. Report recursive rendering** — `generateReport` renders a nested `LoopExecutionResult` child as a generic step with status "unknown". Add a recursive rendering path.

**d. Tests** — add: nested-loop prompt path validation; child output propagation across scope; inner `outputEscapeCondition` stops only inner loop; `generateReport` produces meaningful output for nested loops.

---

### S-09 — `generateReport` should recursively render nested loop children

Detect `LoopExecutionResult` children (test for `"iterations" in child && "stoppedBecause" in child`) and render them as nested loop blocks instead of generic steps with unknown status.

---

### S-13 — `validateLoop` missing whitespace `inputEscapeCondition` rejection for Python/Bash children

A whitespace-only `inputEscapeCondition` on a Python or Bash step inside a loop passes all validation. At runtime `.includes("")` matches everything, silently skipping the step.

Fix: add the same whitespace rejection that top-level Python/Bash steps get, inside `validateLoop`.

---

### S-14 — `findProjectRoot` hard-coded depth limit of 10

Replace the `for (let i = 0; i < 10; i++)` limit in `debug-logger.ts` with 20–30, or use `path.parse(current).root` to stop at the filesystem root. Deep project trees silently fall back to `process.cwd()` for log placement.

---

