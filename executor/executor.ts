import { formatDuration } from "../utils.js";
import type { PipelineStep, VariableValue, ExecutionStepResult } from "../pipeline/types.js";
import { debugLogSection, debugLog } from "../debug-logger.js";
import { getExecutor } from "./registry.js";
import { registerBuiltinExecutors } from "./builtin/index.js";
import { buildPluginHelpers } from "./plugin-api.js";
import { AsyncSteps } from "./async-steps.js";
import { UsageTracker } from "./usage-tracker.js";
import { STOPPED, stoppedProcessesEnded, stopSignal } from "./stop.js";
import { failureText } from "./failure.js";
import { withPipelineEvents, withStepEvents } from "./run-events.js";
import { loadRunState, saveRunState, clearRunState } from "./run-state.js";

registerBuiltinExecutors();

interface PipelineResult {
  steps: ExecutionStepResult[];
  totalDurationMs: number;
  startTime: number;
  endTime: number;
  pipelinePath: string;
  failed?: boolean;
  failReason?: string;
  stopped?: boolean;
}

export async function executePipeline(
  pipeline: PipelineStep[],
  userPrompt: string,
  basePath: string,
  debugCtx: any
): Promise<PipelineResult> {
  return withPipelineEvents(pipeline, userPrompt, basePath, () => runPipeline(pipeline, userPrompt, basePath, debugCtx));
}

async function runPipeline(
  pipeline: PipelineStep[],
  userPrompt: string,
  basePath: string,
  debugCtx: any
): Promise<PipelineResult> {
  const isDebug = !!(debugCtx as any).isDebug;
  const usage = ((debugCtx as any).usage ?? new UsageTracker()).child();
  debugCtx = { ...debugCtx, usage };

  if (isDebug) {
    debugLogSection("PIPELINE EXECUTION START");
    debugLog(`Pipeline file: ${basePath}`);
    debugLog(`User prompt: ${userPrompt || "(none)"}`);
    debugLog(`Steps count: ${pipeline.length}`);
  }

  const startTime = Date.now();

  const variables: VariableValue = {
    ...loadRunState(basePath, userPrompt),
    "user:prompt": userPrompt,
  };

  if (isDebug) {
    debugLog(`Initial variables: ${JSON.stringify(variables)}`);
  }

  const settled: ExecutionStepResult[] = new Array(pipeline.length);
  const asyncSteps = new AsyncSteps("", isDebug, { one: "Step", many: "step(s)" });
  const signal = stopSignal(debugCtx);
  let failure: { reason: string } | undefined;
  let thrown: { error: unknown } | undefined;

  const finishStep = (i: number, step: PipelineStep, result: ExecutionStepResult) => {
    settled[i] = result;

    // Stop on any step failure (prompt with no model response, validator exhausted, or a loop containing one)
    const stepFailed = (result as TPromptResult).modelFailed || (result as TPromptResult).validatorFailed || (result as any).failed;
    if (stepFailed) {
      failure ??= {
        reason: (result as any).failReason
          || ((result as TPromptResult).validatorFailed ? `Step "${step.id}" output validation failed after ${10} attempts` : `Step "${step.id}" ${failureText(result)}`),
      };
      return;
    }

    if ((result as TPromptResult).escaped === undefined && !(result as any).noOutput && "output" in result) {
      variables[`${step.id}:output`] = (result as any).output;
      if (isDebug) {
        const actualOutput = String((result as any).output || "");
        const outputPreview = actualOutput.length > 500 ? `${actualOutput.substring(0, 500)}... [truncated]` : actualOutput;
        debugLog(`Variable set: ${step.id}:output (${actualOutput.length} chars)`);
        debugLog(`Output preview: ${outputPreview}`);
      }
    } else if ((result as TPromptResult).escaped !== undefined) {
      if (isDebug) {
        debugLog(`Skipped step "${step.id}": input escape condition matched, no variable set`);
      }
    } else {
      if (isDebug) {
        debugLog(`Step "${step.id}" (${step.type}) completed, no output variable set`);
      }
    }
  };

  for (let i = 0; i < pipeline.length && !failure && !thrown && !signal.aborted; i++) {
    const step = pipeline[i];

    if (isDebug) {
      debugLogSection(`STEP ${i + 1}/${pipeline.length}: ${step.id} (${step.type})`);
    }

    if (i > 0) {
      await new Promise(r => setTimeout(r, 50));
    }

    await asyncSteps.waitBefore(step);
    if (failure || thrown || signal.aborted) break;

    if ((debugCtx as any).ui) {
      (debugCtx.ui as any).setWorkingMessage(`[${i + 1}/${pipeline.length}] ${step.id} (${step.type})`);
    }

    if ((step as any).async === true) {
      asyncSteps.start(step.id, async () => {
        finishStep(i, step, await executeStep(step, basePath, variables, debugCtx));
      }, (error) => { thrown ??= { error }; });
      continue;
    }

    try {
      finishStep(i, step, await executeStep(step, basePath, variables, debugCtx));
    } catch (error) {
      thrown = { error };
    }
  }

  await asyncSteps.waitAll();

  const stopped = signal.aborted && !thrown;
  if (stopped) failure = { reason: STOPPED };

  const stepsResults = settled.filter(result => result !== undefined);

  try {
    if (thrown || failure) {
      saveRunState(pipeline, basePath, userPrompt, variables);
    } else {
      clearRunState(basePath);
    }
  } catch (error) {
    const warning = `The outputs kept for the next run were not updated: ${error instanceof Error ? error.message : String(error)}`;
    if ((debugCtx as any).ui) {
      (debugCtx.ui as any).notify(warning, "warning");
    }
  }

  if (thrown) throw thrown.error;

  if (failure) {
    if ((debugCtx as any).ui) {
      (debugCtx.ui as any).notify(stopped ? "Pipeline stopped" : `Pipeline FAILED: ${failure.reason}`, stopped ? "info" : "error");
    }

    if (isDebug) {
      debugLog(stopped ? STOPPED : `[ERROR] PIPELINE FAILURE: ${failure.reason}. Stopping pipeline immediately`);
      debugLogSection(`PIPELINE EXECUTION END (${stopped ? "STOPPED" : "FAILED"})`);
      debugLog(usage.grandTotal());
    }

    const endTime = Date.now();
    return {
      steps: stepsResults,
      totalDurationMs: endTime - startTime,
      startTime,
      endTime,
      pipelinePath: basePath,
      failed: true,
      failReason: failure.reason,
      ...(stopped ? { stopped } : {}),
    };
  }

  const endTime = Date.now();

  if (isDebug) {
    debugLogSection("PIPELINE EXECUTION END");
    debugLog(`Total duration: ${formatDuration(endTime - startTime)}`);
    debugLog(usage.grandTotal());
  }

  return {
    steps: stepsResults,
    totalDurationMs: endTime - startTime,
    startTime,
    endTime,
    pipelinePath: basePath,
  };
}

type TPromptResult = any;

export async function executeStep(
  step: PipelineStep,
  basePath: string,
  variables: VariableValue,
  debugCtx: any,
  parentScope: string = "",
  breadcrumb: string = ""
): Promise<ExecutionStepResult> {
  const fullPath = breadcrumb ? `${breadcrumb} -> ${step.id}` : step.id;
  return withStepEvents(step, parentScope, fullPath, () => runStep(step, basePath, variables, debugCtx, parentScope, breadcrumb, fullPath));
}

async function runStep(
  step: PipelineStep,
  basePath: string,
  variables: VariableValue,
  debugCtx: any,
  parentScope: string,
  breadcrumb: string,
  fullPath: string
): Promise<ExecutionStepResult> {
  const isDebug = !!(debugCtx as any).isDebug;
  const executor = getExecutor(step.type);

  if (!executor) {
    throw new Error(`Unknown step type: ${(step as any).type}`);
  }

  let finishRunning: (() => void) | undefined;
  if (!executor.container) {
    finishRunning = (debugCtx as any).runningSteps?.start(`Step "${step.id}" (${step.type}) – ${fullPath}`);
    if ((debugCtx as any).ui) {
      (debugCtx.ui as any).setWorkingMessage(fullPath);
    }
    if (isDebug) debugLog(`Running: ${fullPath}`);
  }
  const usage = ((debugCtx as any).usage ?? new UsageTracker()).startStep(isDebug);
  const signal = stopSignal(debugCtx);
  const stopped = async (result?: any) => {
    await stoppedProcessesEnded(signal);
    return { stepId: step.id, timestamp: Date.now(), ...result, failed: true, failReason: STOPPED, stopped: true, stepType: step.type } as ExecutionStepResult;
  };

  try {
    const result = await executor.execute(step, {
      basePath,
      variables,
      debugCtx,
      parentScope,
      breadcrumb,
      fullPath,
      isDebug,
      executeStep,
      helpers: buildPluginHelpers(),
      usage,
      signal,
    });
    if (signal.aborted) return await stopped(result);

    return { ...result, stepType: step.type } as ExecutionStepResult;
  } catch (error) {
    if (signal.aborted) return await stopped();
    throw error;
  } finally {
    usage.finish();
    finishRunning?.();
  }
}
