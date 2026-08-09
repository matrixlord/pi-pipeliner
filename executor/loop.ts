import type { LoopStep, PipelineStep, VariableValue, ExecutionStepResult } from "../pipeline/types.js";
import { debugLog } from "../debug-logger.js";
import { buildSummaryPrompt, type RanChild } from "./loop-summary-utils.js";
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

export { buildSummaryPrompt } from "./loop-summary-utils.js";

export async function executeLoop(
  loop: LoopStep,
  basePath: string,
  parentVariables: VariableValue,
  debugCtx: any,
  executeChildStep: (step: PipelineStep, basePath: string, variables: VariableValue, debugCtx: any, parentScope: string, breadcrumb: string) => Promise<ExecutionStepResult>,
  childScope: string,
  parentBreadcrumb: string = ""
): Promise<{ iterations: number; stoppedBecause: "max_iterations_reached" | "output_escape_condition_met" | "input_escape_condition_met" | "child_step_failed"; childrenResults: Array<any>; failed?: boolean; failReason?: string; summary?: string }> {
  const isDebug = !!(debugCtx?.isDebug);

  let iteration = 0;
  const maxIterations = loop.max;
  const outputEscapeCondition = loop.outputEscapeCondition;
  const inputField = loop.input ?? "";
  const inputEscapeCond = loop.inputEscapeCondition ?? "";
  const summarize = loop.summarize === true || !!(loop as any).summaryPromptPath;
  const summaryWordLimit = loop.summaryWordLimit ?? 300;
  const summaryPromptPath = (loop as any).summaryPromptPath as string | undefined;

  if (isDebug) {
    debugLog(`Loop "${loop.id}" starting: max=${maxIterations}, output escape condition=${JSON.stringify(outputEscapeCondition ?? null)}`);
    if (summarize) {
      debugLog(`  Loop has summarize=true, summaryWordLimit=${summaryWordLimit}${summaryPromptPath ? `, summaryPromptPath=${summaryPromptPath}` : ""}`);
    }
    if (inputField && inputEscapeCond) {
      debugLog(`  Loop has input field and inputEscapeCondition — will check before each iteration`);
    } else if (inputField) {
      debugLog(`  Loop has input field but no inputEscapeCondition set`);
    }
  }

  let currentSummary: string | undefined;
  const allChildrenResults: Array<any> = [];

  while (iteration < maxIterations) {
    iteration++;

    const loopBreadcrumb = `${parentBreadcrumb ? parentBreadcrumb + " -> " : ""}${loop.id} ${iteration}/${maxIterations}`;

    if (debugCtx?.ui) {
      (debugCtx.ui as any).notify(`Loop "${loop.id}" – iteration ${iteration}/${maxIterations} starting`, "info");
    }

    if (isDebug) {
      debugLog(`--- ${loopBreadcrumb} ---`);
      const nonEmptyVars = Object.keys(parentVariables).filter(k => parentVariables[k].length > 0);
      debugLog(`  Variables in scope: ${nonEmptyVars.length > 0 ? nonEmptyVars.join(", ") : "(none)"}`);
    }

    const resolvedInput = resolveLoopInput(inputField, parentVariables);

    if (isDebug && inputField) {
      debugLog(`Iteration ${iteration}: loop input resolved to (${resolvedInput.length} chars): ${JSON.stringify(resolvedInput.substring(0, 200))}`);
    }

    // Step 1: Check input escape condition — stop immediately, no summary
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

    for (const child of loop.children) {
      if (debugCtx?.ui) {
        (debugCtx.ui as any).notify(`Step "${child.id}" (${child.type}) starting – iteration ${iteration}`, "info");
      }

      const stepResult = await executeChildStep(child, basePath, parentVariables, debugCtx, childScope, loopBreadcrumb);
      const result: any = { ...stepResult, stepId: `iteration_${iteration}.${child.id}` };

      // Child model failure — return immediately, no summary
      if (result.modelFailed || result.failed) {
        childResults.push(result);
        allChildrenResults.push(...childResults);

        const failReason = result.failReason ||
          `Child step "${child.id}" in loop "${loop.id}" (iteration ${iteration}) returned no response from model`;

        if (isDebug) {
          debugLog(`[ERROR] Loop "${loop.id}" stopped: ${failReason}`);
        }
        if (debugCtx?.ui) {
          (debugCtx.ui as any).notify(`Loop "${loop.id}" stopped: child "${child.id}" failed — no response from model`, "error");
        }

        return {
          iterations: iteration,
          stoppedBecause: "child_step_failed",
          childrenResults: allChildrenResults,
          failed: true,
          failReason,
          summary: currentSummary,
        };
      }

      childResults.push(result);

      // Use summary as fallback for loop children that have no direct output
      // (a nested loop with summarize:true stores its summary in parentVariables
      // via childScope:output; using it here prevents the outer loop from
      // overwriting that key with an empty string)
      const stepOutput = result.output ?? (result as any).summary ?? "";
      parentVariables[`${childScope}:${child.id}:output`] = stepOutput;

      if (isDebug) {
        debugLog(`Loop variable updated: ${childScope}:${child.id}:output (${stepOutput.length} chars)`);
      }

      if (debugCtx?.ui) {
        (debugCtx.ui as any).notify(`Step "${child.id}" (${child.type}) done – iteration ${iteration}`, "info");
      }

      // Track for summary
      ranChildren.push({ id: child.id, output: stepOutput, inputSkipped: result.escaped !== undefined || (result as any).stoppedBecause === "input_escape_condition_met" });

    }

    allChildrenResults.push(...childResults);

    // Check output escape after all children have run for this iteration
    if (checkOutputEscapeConditionMet(outputEscapeCondition, childScope, parentVariables)) {
      outputEscapeHit = true;
    }

    // Step 4: generate summary if enabled and at least one child ran
    if (summarize && ranChildren.length > 0) {
      const prevSummary = parentVariables[`${childScope}:output`] ?? "";
      const summaryPromptText = buildSummaryPrompt(ranChildren, prevSummary, summaryWordLimit, summaryPromptPath);

      if (isDebug) {
        debugLog(`Summary call for loop "${loop.id}" iteration ${iteration}:`);
        debugLog(`  prompt sent (${summaryPromptText.length} chars): ${summaryPromptText}`);
      }

      const newSummary = await callSummaryModel(summaryPromptText, (debugCtx as any).model, loop.id, iteration, childScope, isDebug);

      if (newSummary !== null) {
        parentVariables[`${childScope}:output`] = newSummary;
        currentSummary = newSummary;

        if (isDebug) {
          debugLog(`  model response (${newSummary.length} chars): ${newSummary}`);
          debugLog(`  stored at key: ${childScope}:output`);
        }
      } else {
        if (isDebug) {
          debugLog(`[WARN] summary model call failed — {${childScope}:output} unchanged`);
        }
      }
    }

    // Step 5: if outputEscapeCondition was hit, return now (after summary)
    if (outputEscapeHit) {
      if (debugCtx?.hasUI) {
        (debugCtx as any).ui.notify(`Loop "${loop.id}" stopped because output escape condition ${JSON.stringify(outputEscapeCondition)} was met`, "info");
      }
      if (isDebug) {
        debugLog(`Loop "${loop.id}" stopped: output escape condition matched at iteration ${iteration}`);
      }

      return {
        iterations: iteration,
        stoppedBecause: "output_escape_condition_met",
        childrenResults: allChildrenResults,
        summary: currentSummary,
      };
    }
  }

  const failReason = `Loop "${loop.id}" exhausted all ${maxIterations} iterations without meeting the exit condition`;

  if (debugCtx?.hasUI) {
    (debugCtx as any).ui.notify(`Loop "${loop.id}" FAILED: max iterations (${maxIterations}) reached`, "error");
  }
  if (isDebug) {
    debugLog(`[ERROR] Loop "${loop.id}" stopped: max iterations (${maxIterations}) exhausted — treating as failure`);
  }

  return {
    iterations: iteration,
    stoppedBecause: "max_iterations_reached",
    childrenResults: allChildrenResults,
    summary: currentSummary,
    failed: true,
    failReason,
  };
}

async function callSummaryModel(
  prompt: string,
  model: any,
  loopId: string,
  iteration: number,
  childScope: string,
  isDebug: boolean
): Promise<string | null> {
  const maxRetries = 2;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      if (isDebug) {
        debugLog(`Summary model retry ${attempt}/${maxRetries} for loop "${loopId}" iteration ${iteration}`);
      }
      await new Promise<void>((r) => setTimeout(r, 1000));
    }

    try {
      const { session } = await createAgentSession({
        sessionManager: SessionManager.inMemory(),
        model,
        cwd: process.cwd(),
        tools: [],
      });

      let accumulatedText = "";
      session.subscribe((event: any) => {
        if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          accumulatedText += event.assistantMessageEvent.delta;
        }
      });

      await session.prompt(`tool: No tools allowed\n\n${prompt.trim()}`);
      session.dispose();

      const result = accumulatedText.trim();
      if (result) {
        if (attempt > 0 && isDebug) {
          debugLog(`Summary model succeeded on retry ${attempt}/${maxRetries} for loop "${loopId}" iteration ${iteration}`);
        }
        return result;
      }
      // Empty result — fall through to retry
    } catch (err) {
      if (attempt === maxRetries && isDebug) {
        const msg = err instanceof Error ? err.message : String(err);
        debugLog(`Summary model call failed for loop "${loopId}" at iteration ${iteration}: ${msg}`);
      }
    }
  }

  if (isDebug) {
    debugLog(`Summary model call for loop "${loopId}" iteration ${iteration} returned empty after ${maxRetries + 1} attempts — ${childScope}:output unchanged`);
  }
  return null;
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

  let result = inputTemplate;

  const matches = inputTemplate.match(/\{([^{}]+)\}/g);
  if (!matches) return result;

  for (const match of matches) {
    if (!match.includes(":")) continue;

    const inner = match.slice(1, -1);
    const parts = inner.split(":");

    if (parts.length >= 2) {
      const type = parts[parts.length - 1];
      const id = parts.slice(0, -1).join(":");
      const key = `${id}:${type}`;

      if (id === "new" && type === "line") {
        result = result.replace(match, "\n");
      } else if (key in allVars) {
        result = result.replace(match, allVars[key]);
      } else if (type === "output") {
        result = result.replace(match, "");
      } else {
        result = result.replace(match, "");
      }
    }
  }

  return result;
}
