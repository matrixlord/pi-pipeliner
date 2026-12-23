// Tests that executeStep actually resolves a per-step "model" override through
// debugCtx.modelRegistry at runtime — imports the real executor.ts (mocked SDK)
// instead of inlining expressions, so it catches real wiring bugs.
//
// Run with:
//   node --import ~/.pi/agent/extensions/pipeliner/tests/mocks/hooks.mjs \
//        --experimental-strip-types \
//        ~/.pi/agent/extensions/pipeliner/tests/model-override-executor.test.ts

import { executeStep } from "../executor/executor.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";
import { initDebugLogger, resetDebugLogger, getLogPath } from "../debug-logger.js";
import * as fs from "fs";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");

// retry: 0 makes a step with no model response fail on the first attempt
// (no 10s wait between retries) — the mock session never emits text.
function makeStep(overrides: Record<string, any> = {}) {
  return { id: "p1", type: "prompt" as const, path: "hello.md", retry: 0, ...overrides };
}

// ─── No model override — falls back to debugCtx.model, registry never consulted ──

console.log("no model override — uses debugCtx.model, does not call modelRegistry.find");

{
  let findCalled = false;
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: {
      find: (_p: string, _m: string) => { findCalled = true; return undefined; },
      hasConfiguredAuth: () => true,
    },
  };

  const result: any = await executeStep(makeStep(), "/tmp", {}, debugCtx);

  assert(findCalled === false, "modelRegistry.find is not called when step has no model field");
  assert(result.modelFailed === true, "step fails (mock session returns no text) — expected for this harness");
  assert(result.output === "(no response from model)", "failure reaches the session — not an early model-resolution error");
}

// ─── Valid override — resolves via registry, reaches the session ─────────────────

console.log("\nvalid model override — resolves via modelRegistry.find and reaches the session");

{
  let findArgs: [string, string] | null = null;
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: {
      find: (provider: string, modelId: string) => {
        findArgs = [provider, modelId];
        return { id: modelId, provider };
      },
      hasConfiguredAuth: () => true,
    },
  };

  const result: any = await executeStep(makeStep({ model: "anthropic/claude-sonnet-5" }), "/tmp", {}, debugCtx);

  assert(findArgs !== null && findArgs[0] === "anthropic" && findArgs[1] === "claude-sonnet-5", "modelRegistry.find called with (provider, modelId) split from \"anthropic/claude-sonnet-5\"");
  assert(result.output === "(no response from model)", "resolved override reaches the session (mock gives no text) — not a model-resolution error");
  assert(!String(result.output).startsWith("(model error:"), "no early model-error message when resolution succeeds");
}

// ─── Model id containing extra slashes — only the first slash separates provider ─

console.log("\nmodel id with additional slashes — provider is up to the first slash only");

{
  let findArgs: [string, string] | null = null;
  const debugCtx: any = {
    isDebug: false,
    model: undefined,
    modelRegistry: {
      find: (provider: string, modelId: string) => { findArgs = [provider, modelId]; return { id: modelId, provider }; },
      hasConfiguredAuth: () => true,
    },
  };

  await executeStep(makeStep({ model: "openrouter/anthropic/claude-3-opus" }), "/tmp", {}, debugCtx);

  assert(findArgs !== null && findArgs[0] === "openrouter" && findArgs[1] === "anthropic/claude-3-opus", "provider is text before first slash; model id keeps remaining slashes");
}

// ─── Model not found in catalog — fails immediately, session never reached ───────

console.log("\nmodel override not found in catalog — fails before reaching the session");

{
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: {
      find: () => undefined,
      hasConfiguredAuth: () => true,
    },
  };

  const result: any = await executeStep(makeStep({ model: "openai/gpt-4o" }), "/tmp", {}, debugCtx);

  assert(result.modelFailed === true, "unresolvable model override fails the step");
  assert(result.output === '(model error: "openai/gpt-4o" not found in model catalog)', "exact model-not-found error message");
}

// ─── Model resolves but no credentials configured — fails immediately ────────────

console.log("\nmodel override resolves but has no configured credentials — fails before reaching the session");

{
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: {
      find: (provider: string, modelId: string) => ({ id: modelId, provider }),
      hasConfiguredAuth: () => false,
    },
  };

  const result: any = await executeStep(makeStep({ model: "anthropic/claude-sonnet-5" }), "/tmp", {}, debugCtx);

  assert(result.modelFailed === true, "override without configured credentials fails the step");
  assert(result.output === '(model error: no credentials configured for "anthropic/claude-sonnet-5")', "exact no-credentials error message");
}

// ─── Registry without hasConfiguredAuth — auth check is skipped, not a crash ─────

console.log("\nmodelRegistry without hasConfiguredAuth — resolution still proceeds");

{
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: {
      find: (provider: string, modelId: string) => ({ id: modelId, provider }),
      // no hasConfiguredAuth method at all
    },
  };

  const result: any = await executeStep(makeStep({ model: "anthropic/claude-sonnet-5" }), "/tmp", {}, debugCtx);

  assert(result.output === "(no response from model)", "missing hasConfiguredAuth does not crash — falls through to the session");
}

// ─── Override still resolves for a step nested inside a loop (breadcrumb/scope set) ─

console.log("\nmodel override resolves the same way for a loop-child step");

{
  let findArgs: [string, string] | null = null;
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: {
      find: (provider: string, modelId: string) => { findArgs = [provider, modelId]; return { id: modelId, provider }; },
      hasConfiguredAuth: () => true,
    },
  };

  const result: any = await executeStep(
    makeStep({ id: "reviewer", model: "anthropic/claude-opus-4-5" }),
    "/tmp",
    {},
    debugCtx,
    "loop1",
    "loop1 1/3"
  );

  assert(findArgs !== null && findArgs[0] === "anthropic" && findArgs[1] === "claude-opus-4-5", "loop-child prompt step resolves its model override through the same code path");
  assert(result.output === "(no response from model)", "loop-child override reaches the session same as a top-level step");
}

// ─── --debug logs the selected model for every prompt step ───────────────────────

console.log("\n--debug logs which model was selected per prompt step");

{
  const tmpRoot = fs.mkdtempSync(`${process.env.TEMP || "/tmp"}/pipeliner-model-log-test-`);
  const simulatedGitRoot = `${tmpRoot}/simulated-project`;
  fs.mkdirSync(simulatedGitRoot, { recursive: true });
  fs.writeFileSync(`${simulatedGitRoot}/.git`, "");

  try {
    resetDebugLogger();
    initDebugLogger(`${simulatedGitRoot}/pipelines/test.json`);
    const logPath = getLogPath()!;

    // Default model (no override) — logged as [default]
    {
      const debugCtx: any = {
        isDebug: true,
        model: { id: "default_model", provider: "lmstudio" },
        modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
      };
      await executeStep(makeStep({ id: "no_override_step" }), "/tmp", {}, debugCtx);
      const content = fs.readFileSync(logPath, "utf8");
      assert(content.includes('Prompt "no_override_step" model: lmstudio/default_model [default]'), "debug log shows the default model when no override is set");
    }

    // Resolved override — logged as [override], with the resolved provider/id (not the raw step.model string)
    {
      const debugCtx: any = {
        isDebug: true,
        model: { id: "default_model", provider: "lmstudio" },
        modelRegistry: {
          find: (provider: string, modelId: string) => ({ id: modelId, provider }),
          hasConfiguredAuth: () => true,
        },
      };
      await executeStep(makeStep({ id: "override_step", model: "anthropic/claude-sonnet-5" }), "/tmp", {}, debugCtx);
      const content = fs.readFileSync(logPath, "utf8");
      assert(content.includes('Prompt "override_step" model: anthropic/claude-sonnet-5 [override]'), "debug log shows the resolved override model");
    }

    // No default model configured and no override — logged as (none configured), no crash
    {
      const debugCtx: any = {
        isDebug: true,
        model: undefined,
        modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
      };
      await executeStep(makeStep({ id: "no_model_step" }), "/tmp", {}, debugCtx);
      const content = fs.readFileSync(logPath, "utf8");
      assert(content.includes('Prompt "no_model_step" model: (none configured) [default]'), "debug log handles an undefined default model without crashing");
    }

    // isDebug: false — no model line written at all
    {
      resetDebugLogger();
      initDebugLogger(`${simulatedGitRoot}/pipelines/test2.json`);
      const quietLogPath = getLogPath()!;
      const debugCtx: any = {
        isDebug: false,
        model: { id: "default_model", provider: "lmstudio" },
        modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
      };
      await executeStep(makeStep({ id: "quiet_step" }), "/tmp", {}, debugCtx);
      const content = fs.existsSync(quietLogPath) ? fs.readFileSync(quietLogPath, "utf8") : "";
      assert(!content.includes("quiet_step"), "no model line logged when isDebug is false");
    }
  } finally {
    resetDebugLogger();
    try { fs.rmSync(tmpRoot, { recursive: true }); } catch (e) {}
  }
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case that reaches the mock session leaves a 2-hour MAX_WAIT_MS timer running
// in the losing branch of prompt.ts's Promise.race (harmless inside the long-lived pi
// process, but it would keep this short-lived test process alive otherwise) — exit explicitly.
process.exit(failed > 0 ? 1 : 0);
