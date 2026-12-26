import type { PromptStep, VariableValue } from "../pipeline/types.js";
import { extractVariables, resolvePromptPath } from "../pipeline/helpers.js";
import * as fs from "fs";
import { spawn, type ChildProcess } from "child_process";

import { createAgentSession, SessionManager, DefaultResourceLoader, getAgentDir, type Model, type CreateAgentSessionOptions } from "@earendil-works/pi-coding-agent";
import { debugLog } from "../debug-logger.js";
import { logModelMessage } from "./model-events.js";
import { runtimeWithCliKey } from "./builtin/model.js";
import { abortOnStop, killOnStop, pause, stopSignal } from "./stop.js";
import { trackSessionUsage } from "./session-usage.js";
import type { StepUsage } from "./usage-tracker.js";

const MAX_VALIDATOR_RETRIES = 10;
const MAX_VALIDATOR_OUTPUT = 50_000_000;
const VALIDATOR_STOPPED = "The validation script printed too much text and was stopped.";
const REJECTED_WITHOUT_TEXT = "Your answer was rejected by a validation script. Correct it and answer again.";
const MAX_LENGTH_CONTINUATIONS = 10;
const MAX_COMPACTION_REPROMPTS = 10;
const MAX_IDENTICAL_TOOL_CALLS = 10;
const TOOL_LOOP_ERROR = `same tool call ${MAX_IDENTICAL_TOOL_CALLS} times in a row`;
const HANDLED_ERROR = "a pi extension handled the prompt, the model was not called";
const MAX_START_WAIT_MS = 10_000;
const MAX_WAIT_MS = 2 * 60 * 60 * 1000;

const liveValidators = new Set<ChildProcess>();

// Not session_shutdown: a pipeline keeps running after /reload, and the reloaded
// extension does not know the validators that the old one started.
process.on("exit", () => {
  for (const proc of liveValidators) proc.kill();
});

export type AssembledPrompt =
  | { escaped: true; output: string; variableResolutions: []; inputResolutions: Array<{ original: string; resolved: string }>; promptUsed: string; timestamp: number }
  | { escaped?: undefined; promptUsed: string; systemPrompt: string; userPrompt: string; variableResolutions: Array<{ original: string; resolved: string; variablesUsed: Array<{ id: string; type: string }> }>; resolvedPath: string };

export function assemblePrompt(
  step: PromptStep,
  basePath: string,
  variables: VariableValue,
  isDebug: boolean,
  options: { injectTools: boolean }
): AssembledPrompt {
  // Resolve standalone input field and check escape condition BEFORE anything else
  if (step.input && step.inputEscapeCondition) {
    const resolvedInput = resolveInput(step.input, variables);
    
    if (isDebug) {
      debugLog(`Prompt "${step.id}" input field: ${JSON.stringify(resolvedInput)} (${resolvedInput.length} chars)`);
    }
    
    if (resolvedInput.includes(step.inputEscapeCondition)) {
      if (isDebug) {
        const cond = step.inputEscapeCondition;
        debugLog(`Prompt "${step.id}" SKIPPED: input field escape condition "${cond}" matched in resolved input`);
      }

      return {
        escaped: true,
        output: "",
        variableResolutions: [],
        inputResolutions: [{ original: step!.input || '', resolved: resolvedInput }],
        promptUsed: step.input,
        timestamp: Date.now(),
      };
    }
  }

  if (isDebug) {
    debugLog(`Resolving prompt file: ${step.path}`);
  }

  const resolvedPath = findPromptFile(step.path, basePath);

  let promptContent: string;
  try {
    promptContent = fs.readFileSync(resolvedPath, "utf8");
  } catch (err) {
    throw new Error(`Failed to read prompt file: ${step.path} - ${err instanceof Error ? err.message : "unknown error"}`);
  }

  if (isDebug) {
    debugLog(`Prompt file resolved to: ${resolvedPath}`);
    debugLog(`Prompt content length: ${promptContent.length} chars`);
  }

  if (options.injectTools && step.tools !== undefined) {
    promptContent = injectToolsContext(promptContent, step.tools);
    if (isDebug) {
      const label = step.tools.length > 0 ? `[${step.tools.join(", ")}]` : "No tools allowed";
      debugLog(`Prompt "${step.id}" tools context injected: ${label}`);
    }
  }

  const agentsMdContent = readAgentsMd();

  // Collect per-variable resolution details for debug output
  const allResolvedVars: Array<{ id: string; type: string; resolvedTo: string }> = [];

  const prependStr = Array.isArray(step.prepend) ? step.prepend.join("\n") : (step.prepend ?? "");
  let prependText = "";
  if (prependStr.trim()) {
    const result = resolveVariablesDetailed(prependStr, variables, agentsMdContent);
    prependText = result.text;
    allResolvedVars.push(...result.varDetails);
  }

  const appendStr = Array.isArray(step.append) ? step.append.join("\n") : (step.append ?? "");
  let appendText = "";
  if (appendStr.trim()) {
    const result = resolveVariablesDetailed(appendStr, variables, agentsMdContent);
    appendText = result.text;
    allResolvedVars.push(...result.varDetails);
  }

  // Debug: log per-variable resolution details
  if (isDebug && allResolvedVars.length > 0) {
    debugLog(`Variable resolutions for step "${step.id}":`);
    for (const vr of allResolvedVars) {
      const val = JSON.stringify(vr.resolvedTo ?? "");
      let displayVal: string;
      if (!vr.resolvedTo && !(vr.id === "agents_md" && vr.type === "prompt")) {
        // Unresolved reference: step hasn't run yet or doesn't exist
        displayVal = '"" (unresolved)';
      } else {
        const maxPreview = 200;
        if ((vr.resolvedTo?.length ?? 0) > maxPreview) {
          displayVal = val.substring(1, Math.min(maxPreview + 3, val.length - 1)) + '...';
        } else {
          displayVal = val;
        }
      }
      debugLog(`    {${vr.id}:${vr.type}} → ${displayVal}`);
    }
  }

  // Assemble prompt: prepend \n\n content \n\n append (matching original structure)
  const parts = [prependText, promptContent, appendText].filter(s => s.length > 0);
  const promptUsed = parts.join("\n\n").trim();
  const inputs = [prependText, appendText].filter(s => s.length > 0).join("\n\n").trim();
  const systemPrompt = inputs ? promptContent.trim() : "";
  const userPrompt = inputs || promptUsed;

  // Build the final resolution records for report output (simple text-level)
  const variableResolutions: Array<{ original: string; resolved: string; variablesUsed: Array<{ id: string; type: string }> }> = [];

  if (step.prepend) {
    const varsUsed = extractVariables(prependStr);
    variableResolutions.push({ original: prependStr, resolved: prependText, variablesUsed: varsUsed });
  }

  if (step.append) {
    const varsUsed = extractVariables(appendStr);
    variableResolutions.push({ original: appendStr, resolved: appendText, variablesUsed: varsUsed });
  }

  return { promptUsed, systemPrompt, userPrompt, variableResolutions, resolvedPath };
}

// Hides the other skills instead of removing them: /skill:<name> in a prompt still finds them.
export function hideOtherSkills<T extends { name: string; disableModelInvocation: boolean }>(skills: T[], patterns?: string[]): T[] {
  if (!patterns) return skills;
  const expressions = patterns.map((pattern) => new RegExp(pattern));
  return skills.map((skill) =>
    expressions.some((expression) => expression.test(skill.name)) ? skill : { ...skill, disableModelInvocation: true });
}

async function waitForIdle(idle: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, MAX_WAIT_MS); });
  await Promise.race([idle, limit]);
  clearTimeout(timer);
}

export async function executePrompt(
  step: PromptStep,
  basePath: string,
  variables: VariableValue,
  debugCtx: any,
  model: Model<any> | undefined,
  usage: StepUsage
): Promise<{ output?: string; modelFailed?: boolean; modelError?: string; validatorFailed?: boolean; cutOff?: boolean; promptUsed: string; variableResolutions: Array<{ original: string; resolved: string; variablesUsed: Array<{ id: string; type: string }> }>; selectedPrompt?: string; escaped?: true | { reason: string }; timestamp?: number }> {
  const isDebug = !!(debugCtx as any).isDebug;

  const assembled = assemblePrompt(step, basePath, variables, isDebug, { injectTools: true });
  if (assembled.escaped) return assembled as any;
  const { promptUsed, systemPrompt, userPrompt, variableResolutions, resolvedPath } = assembled;

  if (isDebug) {
    if (step.tools === undefined) {
      debugLog(`Session tools: (unrestricted)`);
    } else if (step.tools.length === 0) {
      debugLog(`Session tools: (none, no tools allowed)`);
    } else {
      debugLog(`Session tools restricted to: [${step.tools.join(", ")}]`);
    }
  }

  const validatorPath = (step as any).validator as string | undefined;

  const signal = stopSignal(debugCtx);
  const maxRetries = step.retry ?? 3;
  let output = "";
  let cutOff = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      if (isDebug) {
        debugLog(`Prompt "${step.id}" retry ${attempt}/${maxRetries}`);
      }
      await pause(10_000 * 2 ** (attempt - 1), signal);
    }
    signal.throwIfAborted();

    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      skillsOverride: (base) => ({ ...base, skills: hideOtherSkills(base.skills, step.skills) }),
      systemPromptOverride: (base) => base ?? " ",
      appendSystemPromptOverride: (base) => (systemPrompt ? [...base, systemPrompt] : base),
    });
    await resourceLoader.reload();

    let session: any;
    let release: (() => void) | undefined;
    try {
      const sessionOptions: CreateAgentSessionOptions = {
        sessionManager: SessionManager.inMemory(),
        model,
        modelRuntime: await runtimeWithCliKey(debugCtx),
        cwd: process.cwd(),
        resourceLoader,
      };
      if (step.tools) {
        sessionOptions.tools = step.tools;
      }
      if (step.effort) {
        sessionOptions.thinkingLevel = step.effort;
      }
      ({ session } = await createAgentSession(sessionOptions));
      release = abortOnStop(session, signal);
      trackSessionUsage(session, usage);

      // Disable session-level auto-retry: the pipeliner owns the retry loop.
      // Session auto-retry sends agent.continue() to LM Studio before the
      // previous connection closes, causing cascading queued sessions (+N QUEUED).
      // NOTE: this does NOT affect compaction: compaction is a separate code path.
      // An override stays in memory: setAutoRetryEnabled() would save it to the user's settings.
      session.settingsManager.applyOverrides({ retry: { enabled: false } });

      // Idle tracking: resolve idlePromise only after the session is fully quiet:
      // the run has settled (agent_settled: no compaction, queued message or continuation follows)
      // AND no compaction is in flight, confirmed for 300 ms.
      // The 300 ms window lets a run that an extension requests from agent_settled start.
      // A prompt handled by an extension command or input handler may start no agent run,
      // or start one a little later: until agent_start the window is MAX_START_WAIT_MS.
      let isAgentRunning = false;
      let agentStarted = false;
      let isCompactionRunning = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let resolveIdle!: () => void;

      const confirmIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        if (!isAgentRunning && !isCompactionRunning) {
          idleTimer = setTimeout(() => {
            if (!isAgentRunning && !isCompactionRunning) resolveIdle();
          }, agentStarted ? 300 : MAX_START_WAIT_MS);
        }
      };

      const sendPrompt = async (text: string, options?: { expandPromptTemplates: boolean }) => {
        signal.throwIfAborted();
        agentStarted = false;
        const idlePromise = new Promise<void>((resolve) => { resolveIdle = resolve; });
        await session.prompt(text, options);
        if (!agentStarted) confirmIdle();
        await waitForIdle(idlePromise);
        if (idleTimer) clearTimeout(idleTimer);
        signal.throwIfAborted();
        if (!agentStarted) throw new Error(HANDLED_ERROR);
      };

      // Collect streaming text via events (non-blocking, TUI-safe).
      // Reset on every tool call so only the text after the final tool call
      // is captured, discarding the model's intermediate reasoning.
      let accumulatedText = "";
      let successfulCompaction = false;
      let lastStopReason: string | undefined;
      let lastModelError: string | undefined;
      let lastOutputTokens = 0;
      let lastToolCallKey = "";
      let identicalToolCalls = 0;
      let toolLoopDetected = false;
      session.subscribe((event: any) => {
        // --- idle state machine ---
        if (event.type === "agent_start") {
          isAgentRunning = true;
          agentStarted = true;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
        } else if (event.type === "agent_settled") {
          isAgentRunning = false;
          confirmIdle();
        } else if (event.type === "compaction_start") {
          isCompactionRunning = true;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
        } else if (event.type === "compaction_end") {
          isCompactionRunning = false;
          if (event.willRetry) accumulatedText = "";
          // Track successful threshold compaction: session is alive but needs re-prompting.
          // willRetry=false fires for both failed compaction AND successful threshold compaction.
          // Distinguish by checking result is non-null and no error.
          if (!event.aborted && !event.errorMessage && event.result != null) {
            successfulCompaction = true;
          }
          // Compaction inside a run: agent_settled still follows and confirms idle.
          confirmIdle();
        }

        // --- output capture and debug logging ---
        if (event.type === "tool_execution_start") {
          accumulatedText = "";
          if (isDebug) {
            const raw = JSON.stringify(event.args);
            const args = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
            debugLog(`  [tool] → ${event.toolName}(${args})`, { action: "tool.start", tool: event.toolName, tool_call_id: event.toolCallId, tool_input: raw });
          }
          const toolCallKey = `${event.toolName}:${JSON.stringify(event.args)}`;
          identicalToolCalls = toolCallKey === lastToolCallKey ? identicalToolCalls + 1 : 1;
          lastToolCallKey = toolCallKey;
          if (identicalToolCalls >= MAX_IDENTICAL_TOOL_CALLS && !toolLoopDetected) {
            toolLoopDetected = true;
            if (isDebug) {
              debugLog(`  [session] ${MAX_IDENTICAL_TOOL_CALLS} identical consecutive tool calls, aborting session`);
            }
            void session.abort();
          }
        } else if (event.type === "tool_execution_end") {
          if (isDebug) {
            const raw = JSON.stringify(event.result);
            const result = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
            debugLog(`  [tool] ← ${event.toolName}${event.isError ? " [error]" : ""} ${result}`, {
              action: "tool.end", level: event.isError ? "warn" : "info", outcome: event.isError ? "failure" : "success", durationMs: event.durationMs,
              tool: event.toolName, tool_call_id: event.toolCallId, tool_output: raw,
            });
          }
        } else if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          accumulatedText += event.assistantMessageEvent.delta;
        } else if (event.type === "message_end" && event.message?.role === "assistant") {
          const msg = event.message;
          lastStopReason = msg.stopReason;
          if (msg.stopReason === "error") accumulatedText = "";
          lastModelError = msg.stopReason === "error" ? msg.errorMessage : undefined;
          lastOutputTokens = msg.usage?.output ?? 0;
          if (isDebug) {
            logModelMessage(msg);
            const usage = msg.usage
              ? `input=${msg.usage.input} output=${msg.usage.output} total=${msg.usage.input + msg.usage.output}`
              : "usage=unknown";
            const err = msg.errorMessage ? ` error="${msg.errorMessage}"` : "";
            debugLog(`  [session] assistant message_end: stopReason=${msg.stopReason} ${usage}${err}`);
          }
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
      // Wait for the full cycle: prompt → (overflow → compact → continue)* → idle.
      // session.prompt() waits for the whole run, but not for a run that an extension
      // command starts: only agent_settled marks the end of that one.
      await sendPrompt(userPrompt);

      if (toolLoopDetected) {
        session.dispose();
        if (isDebug) {
          debugLog(`Prompt "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: tool call loop`);
        }
        if (attempt === maxRetries) {
          return { output: "(no response from model)", modelFailed: true, modelError: TOOL_LOOP_ERROR, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
        }
        continue;
      }

      output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");

      // Successful threshold compaction: session is alive with compacted context but
      // never auto-continued (willRetry=false by design in pi). Re-prompt it directly
      // instead of disposing and retrying from scratch.
      //
      // Loop (not if): a re-prompted session may itself hit another threshold
      // compaction before producing output. Each iteration re-prompts and checks
      // again. The loop exits when output is produced OR when idle resolves without
      // a successful compaction (normal empty-output case → falls through to retry).
      // After MAX_COMPACTION_REPROMPTS the attempt has failed: no continuation either.
      let compactionRepromptCount = 0;
      while (!output && successfulCompaction && !toolLoopDetected && compactionRepromptCount < MAX_COMPACTION_REPROMPTS) {
        compactionRepromptCount++;
        successfulCompaction = false;
        accumulatedText = "";
        if (isDebug) {
          debugLog(`  [session] compaction_end: threshold compaction succeeded, re-prompting compacted session (${compactionRepromptCount}/${MAX_COMPACTION_REPROMPTS})`);
        }
        await sendPrompt(userPrompt);
        output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");
      }

      const keepsCompacting = !output && successfulCompaction;

      // stopReason=length with no output: the model was cut off mid-response
      // (typically while generating a tool call), leaving accumulatedText empty.
      // Send a continuation to the same session instead of discarding it.
      // Counter resets per attempt: each new session gets its own budget of 10.
      let lengthContinuationCount = 0;
      while (!output && !keepsCompacting && lastStopReason === "length" && lengthContinuationCount < MAX_LENGTH_CONTINUATIONS) {
        lengthContinuationCount++;
        lastStopReason = undefined;
        accumulatedText = "";
        successfulCompaction = false;
        if (idleTimer) clearTimeout(idleTimer);
        if (isDebug) {
          debugLog(`  [session] stopReason=length with no output, sending continuation (${lengthContinuationCount}/${MAX_LENGTH_CONTINUATIONS})`);
        }
        await sendPrompt("(Continue. Focus on your original instructions)");
        output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");
      }

      // stopReason=stop with thinking-only output (Qwen3 reasoning_content, no text_delta):
      // The model produced non-text tokens then stopped without writing a response.
      // Send one continuation before falling through to retry: single attempt only.
      if (!output && !keepsCompacting && lastStopReason === "stop" && lastOutputTokens > 0) {
        accumulatedText = "";
        successfulCompaction = false;
        if (idleTimer) clearTimeout(idleTimer);
        if (isDebug) {
          debugLog(`  [session] stopReason=stop with thinking-only output (${lastOutputTokens} tokens), sending continuation`);
        }
        await sendPrompt("(Please write your response)");
        output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");
      }

      if (!output) {
        session.dispose();
        if (toolLoopDetected) lastModelError = TOOL_LOOP_ERROR;
        if (isDebug) {
          debugLog(`Prompt "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: ${lastModelError ? `model error: ${lastModelError}` : "no response from model"}`);
        }
        if (attempt === maxRetries) {
          return { output: "(no response from model)", modelFailed: true, modelError: lastModelError, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
        }
        continue;
      }

      if (attempt > 0 && isDebug) {
        debugLog(`Prompt "${step.id}" succeeded on retry ${attempt}/${maxRetries}`);
      }

      // Validator loop: run within the same session (continued conversation)
      if (validatorPath) {
        if (isDebug) {
          debugLog(`  [validator] initial model response (${output.length} chars):\n${output}`);
        }
        let validatorPassed = false;
        let rejection = "";
        for (let vAttempt = 0; vAttempt < MAX_VALIDATOR_RETRIES; vAttempt++) {
          if (output) {
            if (isDebug) {
              debugLog(`  [validator] → ${validatorPath} (attempt ${vAttempt + 1}/${MAX_VALIDATOR_RETRIES})`);
            }
            const { exitCode: vExitCode, stdout: vStdout } = await runValidatorScript(validatorPath, output, signal);
            signal.throwIfAborted();
            if (isDebug) {
              debugLog(`  [validator] ← exit=${vExitCode}: ${vStdout || "(no output)"}`, { action: "validator.end", exit_code: vExitCode, outcome: vExitCode === 0 ? "success" : "failure" });
            }
            if (vExitCode === 0) {
              if (isDebug) debugLog(`  [validator] passed`);
              validatorPassed = true;
              break;
            }
            rejection = vStdout;
          } else if (isDebug) {
            debugLog(`  [validator] empty answer rejected (attempt ${vAttempt + 1}/${MAX_VALIDATOR_RETRIES})`);
          }
          if (vAttempt === MAX_VALIDATOR_RETRIES - 1) break;

          // Continue the session: send validator output as next user message
          if (isDebug) {
            debugLog(`  [validator] re-prompting session (${rejection.length} chars)`);
          }
          accumulatedText = "";
          successfulCompaction = false;
          lastToolCallKey = "";
          if (idleTimer) clearTimeout(idleTimer);
          await sendPrompt(rejection, { expandPromptTemplates: false });
          if (toolLoopDetected || lastStopReason === "error") break;
          output = accumulatedText.trim().replace(/\n{3,}/g, "\n\n");
          if (isDebug) {
            debugLog(`  [validator] model response (${output.length} chars):\n${output}`);
          }
        }

        session.dispose();

        if (toolLoopDetected || lastStopReason === "error") {
          if (isDebug) {
            debugLog(`Prompt "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: ${toolLoopDetected ? "tool call loop" : `model error: ${lastModelError}`}`);
          }
          if (attempt === maxRetries) {
            return { output: "(no response from model)", modelFailed: true, modelError: toolLoopDetected ? TOOL_LOOP_ERROR : lastModelError, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
          }
          continue;
        }

        if (!validatorPassed) {
          if (isDebug) {
            debugLog(`  [validator] exhausted after ${MAX_VALIDATOR_RETRIES} attempts, pipeline failing`);
          }
          return { output, validatorFailed: true, cutOff: lastStopReason === "length", promptUsed, variableResolutions, selectedPrompt: resolvedPath };
        }
      } else {
        session.dispose();
      }

      cutOff = lastStopReason === "length";
      break;
    } catch (err) {
      session?.dispose();
      if (signal.aborted) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (isDebug) {
        debugLog(`Prompt "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: model error: ${errMsg}`);
      }
      if (attempt === maxRetries || errMsg === HANDLED_ERROR) {
        return { output: `(model error: ${errMsg})`, modelFailed: true, modelError: errMsg, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
      }
    } finally {
      release?.();
    }
  }

  return { output, cutOff, promptUsed, variableResolutions, selectedPrompt: resolvedPath };
}

export function readAgentsMd(): string {
  try {
    return fs.readFileSync(`${process.cwd()}/AGENTS.md`, "utf8");
  } catch {
    return "";
  }
}

export function resolveInput(input: string, variables: VariableValue): string {
  return resolveVariablesInString(input, variables, readAgentsMd());
}

export function resolveVariablesInString(
  str: string,
  variables: VariableValue,
  agentsMdContent?: string
): string {
  const allVars: VariableValue = { ...variables };
  try {
    if (typeof process.cwd === 'function' && !allVars["project:path"]) {
      allVars["project:path"] = process.cwd();
    }
  } catch (e) {}

  return str.replace(/\{([^}]+)\}/g, (match, key: string) => {
    // Bare placeholders without colon are not resolved here
    if (!key.includes(":")) return match;

    // Special: {new:line} → newline character
    if (key === "new:line") return "\n";

    // Special: {agents_md:prompt} → AGENTS.md content
    if (key === "agents_md:prompt") return agentsMdContent || "";

    // Special: {user:prompt} → labelled block
    if (key === "user:prompt") return `# Original user prompt\n${allVars[key] ?? ""}`;

    // Unresolved variable reference → replace with empty string
    return key in allVars ? allVars[key] : "";
  });
}

interface ResolveDetailedResult {
  text: string;
  varDetails: Array<{ id: string; type: string; resolvedTo: string }>;
}

export function resolveVariablesDetailed(
  str: string,
  variables: VariableValue,
  agentsMdContent?: string
): ResolveDetailedResult {
  const allVars: VariableValue = { ...variables };
  try {
    if (typeof process.cwd === 'function' && !allVars["project:path"]) {
      allVars["project:path"] = process.cwd();
    }
  } catch (e) {}

  const varDetails: Array<{ id: string; type: string; resolvedTo: string }> = [];

  const text = str.replace(/\{([^{}]+)\}/g, (match, key: string) => {
    if (!key.includes(":")) return match;

    const parts = key.split(":");
    const type = parts[parts.length - 1];
    const id = parts.slice(0, -1).join(":");

    let resolvedValue: string;

    // Special: {new:line} → newline character
    if (id === "new" && type === "line") {
      resolvedValue = "\n";
    // Special: {agents_md:prompt} → AGENTS.md content
    } else if (id === "agents_md" && type === "prompt") {
      resolvedValue = agentsMdContent || "";
    // Special: {user:prompt} → labelled block
    } else if (id === "user" && type === "prompt") {
      const raw = allVars["user:prompt"] ?? "";
      resolvedValue = `# Original user prompt\n${raw}`;
    } else if (key in allVars) {
      resolvedValue = allVars[key];
    } else if (type === "output") {
      // Step output not yet available → resolve to empty string
      resolvedValue = "";
    } else {
      // Unresolved variable reference → replace with empty string
      resolvedValue = "";
    }

    const isNewLine = id === "new" && type === "line";
    const wrappedValue = !isNewLine && resolvedValue
      ? `<input source="${key}">\n${resolvedValue}\n</input>`
      : resolvedValue;
    varDetails.push({ id: id, type: type, resolvedTo: resolvedValue });
    return wrappedValue;
  });

  return { text, varDetails };
}

export function injectToolsContext(content: string, tools: string[]): string {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const toolsValue = tools.length > 0 ? tools.join(", ") : "No tools allowed";

  if (!normalized.startsWith("---")) {
    return `---\ntools: ${toolsValue}\n---\n\n${normalized}`;
  }

  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) return content;

  const fmBlock = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 4).trim();

  const updatedFm = /^tools:/m.test(fmBlock)
    ? fmBlock.replace(/^tools:.*$/m, `tools: ${toolsValue}`)
    : fmBlock.trimEnd() + `\ntools: ${toolsValue}`;

  return `---\n${updatedFm}\n---\n\n${body}`;
}

export async function runValidatorScript(scriptPath: string, input: string, signal?: AbortSignal): Promise<{ exitCode: number; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const proc = spawn("bash", [scriptPath], { cwd: process.cwd() });
    liveValidators.add(proc);
    if (signal) killOnStop(proc, signal);
    const stopAboveLimit = () => {
      if (stdout.length + stderr.length <= MAX_VALIDATOR_OUTPUT) return;
      proc.kill();
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      resolve({ exitCode: 1, stdout: VALIDATOR_STOPPED });
    };
    proc.stdout?.setEncoding("utf8").on("data", (d: string) => { stdout += d; stopAboveLimit(); });
    proc.stderr?.setEncoding("utf8").on("data", (d: string) => { stderr += d; stopAboveLimit(); });
    proc.on("close", (code: number | null) => {
      liveValidators.delete(proc);
      const exitCode = code ?? 1;
      resolve({ exitCode, stdout: (stdout + stderr).trim() || (exitCode === 0 ? "" : REJECTED_WITHOUT_TEXT) });
    });
    proc.on("error", (err: Error) => {
      resolve({ exitCode: 1, stdout: err.message });
    });
    proc.stdin?.on("error", () => {});
    proc.stdin?.write(input);
    proc.stdin?.end();
  });
}

export function findPromptFile(promptName: string, pipelineFilePath: string): string {
  if (!promptName.endsWith(".md")) {
    throw new Error(`Prompt file must end with .md extension`);
  }

  const resolvedPath = resolvePromptPath(promptName, pipelineFilePath);
  if (!fs.existsSync(resolvedPath)) throw new Error(`Prompt file not found: ${promptName}`);
  return resolvedPath;
}
