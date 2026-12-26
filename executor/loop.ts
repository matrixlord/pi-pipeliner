import type { LoopStep, PipelineStep, VariableValue, ExecutionStepResult } from "../pipeline/types.js";
import { debugLog } from "../debug-logger.js";
import { setEventFields, withEventFields } from "../event-log.js";
import { AsyncSteps } from "./async-steps.js";
import { buildSummaryPrompt, addSummaryHeader, stripSummaryHeader, DEFAULT_SUMMARY_TYPE, type RanChild } from "./loop-summary-utils.js";
import { readAgentsMd, runValidatorScript } from "./prompt.js";
import { getExecutor, type SummaryConfig, type SummarySession } from "./registry.js";
import { buildPluginHelpers } from "./plugin-api.js";
import { showSummarizer } from "./running-steps.js";
import { childOrder } from "./greedy-order.js";
import { STOPPED, pause, stopSignal } from "./stop.js";
import { failureText } from "./failure.js";
import { UsageTracker } from "./usage-tracker.js";

export { buildSummaryPrompt } from "./loop-summary-utils.js";

const MAX_SUMMARY_VALIDATOR_RETRIES = 10;

export async function executeLoop(
  loop: LoopStep,
  basePath: string,
  parentVariables: VariableValue,
  debugCtx: any,
  executeChildStep: (step: PipelineStep, basePath: string, variables: VariableValue, debugCtx: any, parentScope: string, breadcrumb: string) => Promise<ExecutionStepResult>,
  childScope: string,
  parentBreadcrumb: string = ""
): Promise<{ iterations: number; stoppedBecause: "max_iterations_reached" | "output_escape_condition_met" | "input_escape_condition_met" | "child_step_failed" | "stopped_by_user"; childrenResults: Array<any>; failed?: boolean; failReason?: string; summary?: string; cutOffSummaries: number[] }> {
  const isDebug = !!(debugCtx?.isDebug);

  let iteration = 0;
  const maxIterations = loop.max;
  const outputEscapeCondition = loop.outputEscapeCondition;
  const inputField = loop.input ?? "";
  const inputEscapeCond = loop.inputEscapeCondition ?? "";
  const summaryConfig: SummaryConfig | undefined = loop.summary;
  const summarize = summaryConfig !== undefined;
  const summaryType = summaryConfig?.type ?? DEFAULT_SUMMARY_TYPE;
  const summaryWordLimit = summaryConfig?.wordLimit ?? 300;
  const summaryPromptPath = summaryConfig?.path;
  const summaryValidator = summaryConfig?.validator;

  if (isDebug) {
    debugLog(`Loop "${loop.id}" starting: max=${maxIterations}, output escape condition=${JSON.stringify(outputEscapeCondition ?? null)}${loop.greedy ? ", greedy" : ""}`);
    if (summarize) {
      debugLog(`  Loop has summary: type=${summaryType}, wordLimit=${summaryWordLimit}${summaryPromptPath ? `, path=${summaryPromptPath}` : ""}${summaryValidator ? `, validator=${summaryValidator}` : ""}`);
    }
    if (inputField && inputEscapeCond) {
      debugLog(`  Loop has input field and inputEscapeCondition, will check before each iteration`);
    } else if (inputField) {
      debugLog(`  Loop has input field but no inputEscapeCondition set`);
    }
  }

  if (loop.isolated) {
    const cleared = Object.keys(parentVariables).filter(k => k.startsWith(`${childScope}:`));
    for (const key of cleared) delete parentVariables[key];
    if (isDebug) {
      debugLog(`  Loop is isolated: cleared ${cleared.length} variable(s) under ${childScope}: ${cleared.join(", ") || "(none)"}`);
    }
  }

  let currentSummary: string | undefined;
  const cutOffSummaries: number[] = [];
  const allChildrenResults: Array<any> = [];
  const escapeIds = new Set(Object.keys(outputEscapeCondition ?? {}));
  let runFirst = new Set<string>();

  const signal = stopSignal(debugCtx);
  const stoppedLoop = () => ({
    iterations: iteration,
    stoppedBecause: "stopped_by_user" as const,
    childrenResults: allChildrenResults,
    failed: true,
    failReason: STOPPED,
    summary: currentSummary,
    cutOffSummaries,
  });

  while (iteration < maxIterations) {
    if (signal.aborted) return stoppedLoop();
    iteration++;
    setEventFields({ iteration });

    const loopBreadcrumb = `${parentBreadcrumb ? parentBreadcrumb + " -> " : ""}${loop.id} ${iteration}/${maxIterations}`;

    if (isDebug) {
      debugLog(`--- ${loopBreadcrumb} ---`, { action: "loop.iteration", max: maxIterations });
      const nonEmptyVars = Object.keys(parentVariables).filter(k => parentVariables[k].length > 0);
      debugLog(`  Variables in scope: ${nonEmptyVars.length > 0 ? nonEmptyVars.join(", ") : "(none)"}`);
    }

    const resolvedInput = resolveLoopInput(inputField, parentVariables);

    if (isDebug && inputField) {
      debugLog(`Iteration ${iteration}: loop input resolved to (${resolvedInput.length} chars): ${JSON.stringify(resolvedInput.substring(0, 200))}`);
    }

    // Step 1: Check input escape condition: stop immediately, no summary
    if (inputField && inputEscapeCond && resolvedInput.includes(inputEscapeCond)) {
      if (isDebug) {
        debugLog(`  → Input escape condition "${inputEscapeCond}" matched in iteration ${iteration}! Stopping entire loop`);
      }

      const skipMarker: any = {
        stepId: `iteration_${iteration}`,
        output: "",
        promptUsed: "(iteration skipped by input escape condition)",
        escaped: true,
        _inputSkippedMeta: {
          resolvedInput: resolvedInput,
          inputEscapeCondition: inputEscapeCond,
        },
      };
      allChildrenResults.push(skipMarker);

      for (const child of loop.children) {
        const skippedResult: any = {
          stepId: `iteration_${iteration}.${child.id}`,
          output: "",
          promptUsed: "(skipped by parent input escape condition)",
          escaped: true,
          _inputSkippedMeta: {
            iteration: iteration,
            childType: child.type,
            resolvedInputForIteration: resolvedInput,
            inputEscapeConditionMatched: inputEscapeCond,
          },
        };
        allChildrenResults.push(skippedResult);

        if (isDebug) {
          debugLog(`  Child "${child.id}" (${child.type}) skipped in iteration ${iteration}`);
        }
      }

      return {
        iterations: iteration,
        stoppedBecause: "input_escape_condition_met",
        childrenResults: allChildrenResults,
        summary: currentSummary,
        cutOffSummaries,
      };
    }

    if (isDebug) {
      debugLog(`  → No input escape match in iteration ${iteration}, proceeding with children`);
    }

    // Step 2: Run children
    const childResults: Array<any> = [];
    const ranChildren: RanChild[] = [];
    let outputEscapeHit = false;

    if (inputField) {
      const inputMarker: any = {
        stepId: `iteration_${iteration}:__INPUT__`,
        output: "",
        promptUsed: `(resolved loop input [${resolvedInput.length} chars]: ${JSON.stringify(resolvedInput.substring(0, 200))})`,
        _inputDisplayOnly: true,
      };
      childResults.push(inputMarker);
    }

    const settled: any[] = new Array(loop.children.length);
    const outputs: string[] = new Array(loop.children.length);
    const asyncChildren = new AsyncSteps(childScope, isDebug, { one: "Child", many: "child(ren)" });
    let failure: { reason: string } | undefined;
    let thrown: { error: unknown } | undefined;
    const order = childOrder(loop.children, escapeIds, runFirst);
    const missed = new Set<string>();

    if (isDebug && runFirst.size > 0) {
      debugLog(`  Greedy: ${[...runFirst].join(", ")} run first; the other escape-condition children start after they finish`);
    }

    const finishChild = (index: number, child: PipelineStep, stepResult: ExecutionStepResult) => {
      const result: any = { ...stepResult, stepId: `iteration_${iteration}.${child.id}` };
      settled[index] = result;

      if (result.modelFailed || result.validatorFailed || result.failed) {
        failure ??= {
          reason: result.failReason || `Child step "${child.id}" in loop "${loop.id}" (iteration ${iteration}) ${result.validatorFailed ? "failed output validation" : failureText(result)}`,
        };
        return;
      }

      if (!result.noOutput) {
        // Use summary as fallback for loop children that have no direct output
        // (a nested loop with summarize:true stores its summary in parentVariables
        // via childScope:output; using it here prevents the outer loop from
        // overwriting that key with an empty string)
        const stepOutput = result.output ?? (result as any).summary ?? "";
        parentVariables[`${childScope}:${child.id}:output`] = stepOutput;
        outputs[index] = stepOutput;

        if (isDebug) {
          debugLog(`Loop variable updated: ${childScope}:${child.id}:output (${stepOutput.length} chars)`);
        }
      }

      if (loop.greedy && escapeIds.has(child.id) && !(parentVariables[`${childScope}:${child.id}:output`] ?? "").includes(outputEscapeCondition[child.id])) {
        missed.add(child.id);
        if (isDebug) {
          debugLog(`  Greedy: "${child.id}" missed its escape condition, no further child starts`);
        }
      }
    };

    for (let position = 0; position < order.length && !failure && !thrown && missed.size === 0 && !signal.aborted; position++) {
      const index = order[position];
      const child = loop.children[index];

      if (escapeIds.has(child.id) && !runFirst.has(child.id)) {
        await asyncChildren.waitFor([...runFirst]);
      }
      await asyncChildren.waitBefore(child);
      if (failure || thrown || missed.size > 0 || signal.aborted) break;

      if ((child as any).async === true) {
        asyncChildren.start(child.id, async () => {
          finishChild(index, child, await executeChildStep(child, basePath, parentVariables, debugCtx, childScope, loopBreadcrumb));
        }, (error) => { thrown ??= { error }; });
        continue;
      }

      try {
        finishChild(index, child, await executeChildStep(child, basePath, parentVariables, debugCtx, childScope, loopBreadcrumb));
      } catch (error) {
        thrown = { error };
      }
    }

    await asyncChildren.waitAll();

    for (let index = 0; index < loop.children.length; index++) {
      const result = settled[index];
      if (!result) continue;
      childResults.push(result);
      if (result.modelFailed || result.validatorFailed || result.failed || result.noOutput) continue;
      ranChildren.push({
        id: loop.children[index].id,
        output: outputs[index],
        inputSkipped: result.escaped !== undefined || result.stoppedBecause === "input_escape_condition_met",
      });
    }

    allChildrenResults.push(...childResults);

    if (thrown) throw thrown.error;
    if (signal.aborted) return stoppedLoop();

    // Child failure: return once running async children finish, no summary
    if (failure) {
      if (isDebug) {
        debugLog(`[ERROR] Loop "${loop.id}" stopped: ${failure.reason}`);
      }
      if (debugCtx?.ui) {
        (debugCtx.ui as any).notify(`Loop "${loop.id}" stopped: ${failure.reason}`, "error");
      }

      return {
        iterations: iteration,
        stoppedBecause: "child_step_failed",
        childrenResults: allChildrenResults,
        failed: true,
        failReason: failure.reason,
        summary: currentSummary,
        cutOffSummaries,
      };
    }

    if (loop.greedy) {
      for (let index = 0; index < loop.children.length; index++) {
        const id = loop.children[index].id;
        if (settled[index] || !escapeIds.has(id)) continue;
        delete parentVariables[`${childScope}:${id}:output`];
        if (isDebug) {
          debugLog(`  Greedy: "${id}" did not run, ${childScope}:${id}:output erased`);
        }
      }
      runFirst = missed;
    }

    // Check output escape after all children have run for this iteration
    if (checkOutputEscapeConditionMet(outputEscapeCondition, childScope, parentVariables)) {
      outputEscapeHit = true;
    }

    // Step 4: generate summary if enabled and at least one child ran
    if (summarize && ranChildren.length > 0) {
      const prevSummary = stripSummaryHeader(parentVariables[`${childScope}:output`] ?? "");
      const summaryPromptText = buildSummaryPrompt(ranChildren, prevSummary, iteration, summaryWordLimit, summaryPromptPath);

      if (isDebug) {
        debugLog(`Summary call for loop "${loop.id}" iteration ${iteration}:`);
        debugLog(`  prompt sent (${summaryPromptText.length} chars): ${summaryPromptText}`);
      }

      const hideSummarizer = showSummarizer(debugCtx, summaryType, `${loopBreadcrumb} -> summary`);
      const newSummary = await withEventFields({ summary: true }, () => callSummaryModel(summaryPromptText, summaryConfig!, summaryType, debugCtx, loop.id, iteration, childScope, isDebug)).finally(hideSummarizer);

      if (newSummary !== null) {
        currentSummary = addSummaryHeader(newSummary.text, iteration);
        if (newSummary.cutOff) cutOffSummaries.push(iteration);
        parentVariables[`${childScope}:output`] = currentSummary;

        if (isDebug) {
          debugLog(`  model response (${newSummary.text.length} chars): ${newSummary.text}`);
          debugLog(`  stored at key: ${childScope}:output`);
        }
      } else {
        currentSummary = parentVariables[`${childScope}:output`];
        if (isDebug) {
          debugLog(`[WARN] summary model call failed, {${childScope}:output} unchanged`);
        }
      }
    }

    if (signal.aborted) return stoppedLoop();

    // Step 5: if outputEscapeCondition was hit, return now (after summary)
    if (outputEscapeHit) {
      if (isDebug) {
        debugLog(`Loop "${loop.id}" stopped: output escape condition matched at iteration ${iteration}`);
      }

      return {
        iterations: iteration,
        stoppedBecause: "output_escape_condition_met",
        childrenResults: allChildrenResults,
        summary: currentSummary,
        cutOffSummaries,
      };
    }
  }

  const failReason = `Loop "${loop.id}" exhausted all ${maxIterations} iterations without meeting the exit condition`;

  if (debugCtx?.hasUI) {
    (debugCtx as any).ui.notify(`Loop "${loop.id}" FAILED: max iterations (${maxIterations}) reached`, "error");
  }
  if (isDebug) {
    debugLog(`[ERROR] Loop "${loop.id}" stopped: max iterations (${maxIterations}) exhausted, treating as failure`);
  }

  return {
    iterations: iteration,
    stoppedBecause: "max_iterations_reached",
    childrenResults: allChildrenResults,
    summary: currentSummary,
    cutOffSummaries,
    failed: true,
    failReason,
  };
}

async function callSummaryModel(
  prompt: string,
  config: SummaryConfig,
  type: string,
  debugCtx: any,
  loopId: string,
  iteration: number,
  childScope: string,
  isDebug: boolean
): Promise<{ text: string; cutOff: boolean } | null> {
  const maxRetries = 2;
  const signal = stopSignal(debugCtx);
  const executor = getExecutor(type);

  for (let attempt = 0; attempt <= maxRetries && !signal.aborted; attempt++) {
    if (attempt > 0) {
      if (isDebug) {
        debugLog(`Summary model retry ${attempt}/${maxRetries} for loop "${loopId}" iteration ${iteration}`);
      }
      await pause(1000, signal);
      if (signal.aborted) break;
    }

    let session: SummarySession | undefined;
    const usage = (debugCtx?.usage ?? new UsageTracker()).startStep(isDebug);
    try {
      if (!executor?.summarize) throw new Error(`summary type "${type}" has no executor that supports summaries`);
      session = await executor.summarize(prompt, config, { debugCtx, isDebug, loopId, iteration, helpers: buildPluginHelpers(), usage, signal });
      let result = session.output.trim();

      if (result && config.validator) {
        result = await validateSummary(session, result, config.validator, loopId, iteration, isDebug, signal);
      }

      if (result) {
        if (attempt > 0 && isDebug) {
          debugLog(`Summary model succeeded on retry ${attempt}/${maxRetries} for loop "${loopId}" iteration ${iteration}`);
        }
        return { text: result, cutOff: !!session.cutOff };
      }
    } catch (err) {
      if (isDebug) {
        const msg = err instanceof Error ? err.message : String(err);
        debugLog(`Summary model attempt ${attempt + 1}/${maxRetries + 1} failed for loop "${loopId}" iteration ${iteration}: ${msg}`);
      }
    } finally {
      session?.dispose();
      usage.finish();
    }
  }

  if (isDebug) {
    debugLog(`Summary model gave no summary for loop "${loopId}" iteration ${iteration} after ${maxRetries + 1} attempts, ${childScope}:output unchanged`);
  }
  return null;
}

async function validateSummary(
  session: SummarySession,
  summary: string,
  validatorPath: string,
  loopId: string,
  iteration: number,
  isDebug: boolean,
  signal: AbortSignal
): Promise<string> {
  let output = summary;
  for (let attempt = 1; attempt <= MAX_SUMMARY_VALIDATOR_RETRIES; attempt++) {
    const { exitCode, stdout } = await runValidatorScript(validatorPath, output, signal);
    signal.throwIfAborted();
    if (isDebug) {
      debugLog(`  [summary validator] ${validatorPath} attempt ${attempt}/${MAX_SUMMARY_VALIDATOR_RETRIES} exit=${exitCode}: ${stdout || "(no output)"}`, { action: "validator.end", exit_code: exitCode, outcome: exitCode === 0 ? "success" : "failure" });
    }
    if (exitCode === 0) return output;
    if (attempt === MAX_SUMMARY_VALIDATOR_RETRIES) break;
    output = (await session.reply(stdout)).trim();
    if (isDebug) {
      debugLog(`  [summary validator] model response (${output.length} chars):\n${output}`);
    }
  }
  if (isDebug) {
    debugLog(`[WARN] summary validator exhausted for loop "${loopId}" iteration ${iteration}, summary discarded`);
  }
  return "";
}

function checkOutputEscapeConditionMet(
  condition: Record<string, string> | undefined,
  childScope: string,
  parentVariables: VariableValue
): boolean {
  if (!condition || typeof condition !== "object") return false;
  for (const [stepId, requiredSubstring] of Object.entries(condition)) {
    const output = parentVariables[`${childScope}:${stepId}:output`] ?? "";
    if (!output.includes(requiredSubstring)) return false;
  }
  return true;
}

function resolveLoopInput(inputTemplate: string, variables: VariableValue): string {
  const allVars: VariableValue = { ...variables };
  try {
    if (typeof process.cwd === "function" && !allVars["project:path"]) {
      allVars["project:path"] = process.cwd();
    }
  } catch (e) {}

  return inputTemplate.replace(/\{([^{}]+)\}/g, (match, key: string) => {
    if (!key.includes(":")) return match;
    if (key === "new:line") return "\n";
    if (key === "agents_md:prompt") return readAgentsMd();
    return key in allVars ? allVars[key] : "";
  });
}
