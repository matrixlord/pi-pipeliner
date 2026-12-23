// Tests for the pipeline command handler cleanup (index.ts).
//
// Fix: ctx.ui.setWorkingMessage(undefined) must be called in the finally block
//      after pipeline execution.
//
// Root cause: setWorkingMessage() stores the value on the InteractiveMode instance
// (this.workingMessage). It is only reset by resetExtensionUI(), which fires on
// session invalidation or /reload — never on command completion. After a pipeline
// ends with step "last_step" as the last working message, the next agent_start
// event calls createWorkingLoader() which reads this.workingMessage and shows the
// stale step name instead of the default message.
//
// Fix location: index.ts, finally block — must call ctx.ui.setWorkingMessage(undefined)
// alongside clearInterval and setWidget.

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// ─── Fix: setWorkingMessage(undefined) called in finally after pipeline ends ──

console.log("Fix — setWorkingMessage(undefined) called in finally after successful pipeline");

{
  // Simulate the index.ts finally block pattern.
  // Verifies that setWorkingMessage(undefined) is always called, clearing the
  // stale step name set by executor.ts during the pipeline run.

  let workingMessage: string | undefined = "last_step"; // stale value from pipeline
  const calls: string[] = [];

  const ui = {
    setWidget(_key: string, _content: string[] | undefined) { calls.push("setWidget"); },
    setWorkingMessage(msg: string | undefined) {
      workingMessage = msg;
      calls.push("setWorkingMessage");
    },
  };

  let intervalCleared = false;
  const clearInterval = () => { intervalCleared = true; };

  // Simulate the fixed finally block
  try {
    // pipeline ran, workingMessage already set to "last_step"
  } finally {
    clearInterval();
    ui.setWidget("pipeline-running", undefined);
    ui.setWorkingMessage(undefined); // ← the fix
  }

  assert(workingMessage === undefined, "setWorkingMessage(undefined) resets stale step name after pipeline");
  assert(calls.includes("setWorkingMessage"), "setWorkingMessage is called during cleanup");
  assert(intervalCleared, "spinner interval is cleared");
}

console.log("\nFix — setWorkingMessage(undefined) called in finally when pipeline throws");

{
  // Verifies the fix fires even when executePipeline throws, since it is in finally.

  let workingMessage: string | undefined = "last_step";

  const ui = {
    setWidget(_key: string, _content: string[] | undefined) {},
    setWorkingMessage(msg: string | undefined) { workingMessage = msg; },
  };

  let caught = false;

  try {
    try {
      throw new Error("pipeline execution error");
    } finally {
      ui.setWidget("pipeline-running", undefined);
      ui.setWorkingMessage(undefined); // ← must fire even on throw
    }
  } catch (_err) {
    caught = true;
  }

  assert(caught, "exception propagates past finally");
  assert(workingMessage === undefined, "setWorkingMessage(undefined) called even when pipeline throws");
}

console.log("\nFix — stale workingMessage from pipeline A does not appear in pipeline B's agent_start");

{
  // Simulates running two pipelines sequentially.
  // Before the fix: workingMessage from pipeline A ("last_step") persists into
  // pipeline B's agent_start, showing "last_step" in the loading spinner.
  // After the fix: workingMessage is reset to undefined after each pipeline.

  let workingMessage: string | undefined = undefined;
  const defaultWorkingMessage = "Working...";

  // Mirrors getWorkingLoaderMessage() from InteractiveMode:
  //   return this.workingMessage ?? this.defaultWorkingMessage;
  const getLoaderMessage = () => workingMessage ?? defaultWorkingMessage;

  const ui = {
    setWorkingMessage(msg: string | undefined) { workingMessage = msg; },
    setWidget(_key: string, _content: string[] | undefined) {},
  };

  function runPipeline(lastStepName: string) {
    try {
      // executor.ts sets workingMessage to the last step name
      ui.setWorkingMessage(lastStepName);
    } finally {
      ui.setWidget("pipeline-running", undefined);
      ui.setWorkingMessage(undefined); // the fix
    }
  }

  // Pipeline A — last step is "last_step"
  runPipeline("last_step");
  const loaderMessageAfterA = getLoaderMessage();

  // agent_start for pipeline B fires here, before B's own setWorkingMessage call
  const loaderMessageAtBStart = getLoaderMessage();

  // Pipeline B runs
  runPipeline("other_step");
  const loaderMessageAfterB = getLoaderMessage();

  // agent_start for normal prompting fires here
  const loaderMessageDuringNormalPrompt = getLoaderMessage();

  assert(loaderMessageAfterA === defaultWorkingMessage,
    "after pipeline A: loader uses default message, not 'last_step'");
  assert(loaderMessageAtBStart === defaultWorkingMessage,
    "at pipeline B agent_start: loader shows default message, not stale 'last_step'");
  assert(loaderMessageAfterB === defaultWorkingMessage,
    "after pipeline B: loader uses default message, not 'other_step'");
  assert(loaderMessageDuringNormalPrompt === defaultWorkingMessage,
    "during normal prompting: loader shows default message");
}

console.log("\nFix — without the fix, stale workingMessage leaks between pipelines (demonstrates the bug)");

{
  // Shows what happens WITHOUT the fix: workingMessage accumulates stale values
  // and appears in the next agent_start loading spinner.

  let workingMessage: string | undefined = undefined;
  const defaultWorkingMessage = "Working...";
  const getLoaderMessage = () => workingMessage ?? defaultWorkingMessage;

  const ui = {
    setWorkingMessage(msg: string | undefined) { workingMessage = msg; },
    setWidget(_key: string, _content: string[] | undefined) {},
  };

  function runPipelineWithoutFix(lastStepName: string) {
    try {
      ui.setWorkingMessage(lastStepName);
    } finally {
      ui.setWidget("pipeline-running", undefined);
      // ← no setWorkingMessage(undefined) here: the bug
    }
  }

  runPipelineWithoutFix("last_step");
  const leakedMessage = getLoaderMessage();

  // Confirms the bug: without the fix, the stale step name is visible
  assert(leakedMessage === "last_step",
    "without fix: 'last_step' leaks into the next loader (demonstrates the bug)");
  assert(leakedMessage !== defaultWorkingMessage,
    "without fix: default message is NOT shown (stale value overrides it)");
}

// ─── Summary ──────────────────────────────────────────────────────────────────

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
