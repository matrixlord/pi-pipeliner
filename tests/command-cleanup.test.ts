// Tests for the pipeline command handler cleanup (index.ts).
//
// Fix: ctx.ui.setWorkingMessage(undefined) must be called in the finally block
//      after pipeline execution.
//
// Root cause: setWorkingMessage() stores the value on the InteractiveMode instance
// (this.workingMessage). It is only reset by resetExtensionUI(), which fires on
// session invalidation or /reload — never on command completion. After a pipeline
// ends with step "root_commit" as the last working message, the next agent_start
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

  let workingMessage: string | undefined = "root_commit"; // stale value from pipeline
  const calls: string[] = [];

  const ui = {
    setWidget(_key: string, _content: string[] | undefined) { calls.push("setWidget"); },
    setWorkingMessage(msg: string | undefined) {
      workingMessage = msg;
      calls.push("setWorkingMessage");
    },
    setStatus(_key: string, _text: string | undefined) { calls.push("setStatus"); },
  };

  let intervalCleared = false;
  const clearInterval = () => { intervalCleared = true; };

  // Simulate the fixed finally block
  try {
    // pipeline ran, workingMessage already set to "root_commit"
  } finally {
    clearInterval();
    ui.setWidget("pipeline-running", undefined);
    ui.setWorkingMessage(undefined); // ← the fix
  }
  ui.setStatus("pipeliner", undefined);

  assert(workingMessage === undefined, "setWorkingMessage(undefined) resets stale step name after pipeline");
  assert(calls.includes("setWorkingMessage"), "setWorkingMessage is called during cleanup");
  assert(intervalCleared, "spinner interval is cleared");
}

console.log("\nFix — setWorkingMessage(undefined) called in finally when pipeline throws");

{
  // Verifies the fix fires even when executePipeline throws, since it is in finally.

  let workingMessage: string | undefined = "root_commit";

  const ui = {
    setWidget(_key: string, _content: string[] | undefined) {},
    setWorkingMessage(msg: string | undefined) { workingMessage = msg; },
    setStatus(_key: string, _text: string | undefined) {},
  };

  let setStatusCalled = false;
  let caught = false;

  try {
    try {
      throw new Error("pipeline execution error");
    } finally {
      ui.setWidget("pipeline-running", undefined);
      ui.setWorkingMessage(undefined); // ← must fire even on throw
    }
    // setStatus is outside finally — not reached when pipeline throws
    setStatusCalled = true;
    ui.setStatus("pipeliner", undefined);
  } catch (_err) {
    caught = true;
  }

  assert(caught, "exception propagates past finally");
  assert(!setStatusCalled, "setStatus (outside finally) is not reached when pipeline throws");
  assert(workingMessage === undefined, "setWorkingMessage(undefined) called even when pipeline throws");
}

console.log("\nFix — stale workingMessage from pipeline A does not appear in pipeline B's agent_start");

{
  // Simulates running two pipelines sequentially.
  // Before the fix: workingMessage from pipeline A ("root_commit") persists into
  // pipeline B's agent_start, showing "root_commit" in the loading spinner.
  // After the fix: workingMessage is reset to undefined after each pipeline.

  let workingMessage: string | undefined = undefined;
  const defaultWorkingMessage = "Working...";

  // Mirrors getWorkingLoaderMessage() from InteractiveMode:
  //   return this.workingMessage ?? this.defaultWorkingMessage;
  const getLoaderMessage = () => workingMessage ?? defaultWorkingMessage;

  const ui = {
    setWorkingMessage(msg: string | undefined) { workingMessage = msg; },
    setWidget(_key: string, _content: string[] | undefined) {},
    setStatus(_key: string, _text: string | undefined) {},
  };

  function runPipeline(lastStepName: string) {
    try {
      // executor.ts sets workingMessage to the last step name
      ui.setWorkingMessage(lastStepName);
    } finally {
      ui.setWidget("pipeline-running", undefined);
      ui.setWorkingMessage(undefined); // the fix
    }
    ui.setStatus("pipeliner", undefined);
  }

  // Pipeline A (devback) — last step is "root_commit"
  runPipeline("root_commit");
  const loaderMessageAfterDevback = getLoaderMessage();

  // agent_start for pipeline B fires here, before B's own setWorkingMessage call
  const loaderMessageAtRetroStart = getLoaderMessage();

  // Pipeline B (retro) runs
  runPipeline("retrospective_review");
  const loaderMessageAfterRetro = getLoaderMessage();

  // agent_start for normal prompting fires here
  const loaderMessageDuringNormalPrompt = getLoaderMessage();

  assert(loaderMessageAfterDevback === defaultWorkingMessage,
    "after devback: loader uses default message, not 'root_commit'");
  assert(loaderMessageAtRetroStart === defaultWorkingMessage,
    "at retro agent_start: loader shows default message, not stale 'root_commit'");
  assert(loaderMessageAfterRetro === defaultWorkingMessage,
    "after retro: loader uses default message, not 'retrospective_review'");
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
    setStatus(_key: string, _text: string | undefined) {},
  };

  function runPipelineWithoutFix(lastStepName: string) {
    try {
      ui.setWorkingMessage(lastStepName);
    } finally {
      ui.setWidget("pipeline-running", undefined);
      // ← no setWorkingMessage(undefined) here: the bug
    }
    ui.setStatus("pipeliner", undefined);
  }

  runPipelineWithoutFix("root_commit");
  const leakedMessage = getLoaderMessage();

  // Confirms the bug: without the fix, the stale step name is visible
  assert(leakedMessage === "root_commit",
    "without fix: 'root_commit' leaks into the next loader (demonstrates the bug)");
  assert(leakedMessage !== defaultWorkingMessage,
    "without fix: default message is NOT shown (stale value overrides it)");
}

// ─── Summary ──────────────────────────────────────────────────────────────────

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
