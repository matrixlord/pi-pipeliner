import type { PipelineStep, PromptStep as TPromptStep, PythonStep, BashStep, VariableValue, ExecutionStepResult, PromptExecutionResult, PythonCallResult, BashCallResult } from "../pipeline/types.js";
import { debugLogSection, debugLog } from "../debug-logger.js";
import { executePrompt, resolveVariablesInString } from "./prompt.js";
import { executePython } from "./python.js";
import { executeBash } from "./bash.js";
import { executeLoop } from "./loop.js";

export async function executePipeline(
  pipeline: PipelineStep[],
  userPrompt: string,
  basePath: string,
  debugCtx: any
): Promise<{
  steps: ExecutionStepResult[];
  totalDurationMs: number;
  startTime: number;
  endTime: number;
  pipelinePath: string;
  failed?: boolean;
  failReason?: string;
}> {
  const isDebug = !!(debugCtx as any).isDebug;

  if (isDebug) {
    debugLogSection("PIPELINE EXECUTION START");
    debugLog(`Pipeline file: ${basePath}`);
    debugLog(`User prompt: ${userPrompt || "(none)"}`);
    debugLog(`Steps count: ${pipeline.length}`);
  }

  const startTime = Date.now();

  const variables: VariableValue = {
    "user:prompt": userPrompt,
  };

  if (isDebug) {
    debugLog(`Initial variables: ${JSON.stringify(variables)}`);
  }

  const stepsResults: ExecutionStepResult[] = [];

  for (let i = 0; i < pipeline.length; i++) {
    const step = pipeline[i];

    if (isDebug) {
      debugLogSection(`STEP ${i + 1}/${pipeline.length}: ${step.id} (${step.type})`);
    }

    if (i > 0) {
      await new Promise(r => setTimeout(r, 50));
    }

    if ((debugCtx as any).ui) {
      (debugCtx.ui as any).setStatus("pipeliner", `Executing: ${step.id} (${step.type})`);
      (debugCtx.ui as any).setWorkingMessage(`[${i + 1}/${pipeline.length}] ${step.id} (${step.type})`);
      (debugCtx.ui as any).notify(`Step "${step.id}" [${i + 1}/${pipeline.length}] starting`, "info");
    }

    const result = await executeStep(step, basePath, variables, debugCtx);
    stepsResults.push(result);

    // Stop immediately on any step failure (prompt with no model response, validator exhausted, or a loop containing one)
    const stepFailed = (result as TPromptResult).modelFailed || (result as TPromptResult).validatorFailed || (result as any).failed;
    if (stepFailed) {
      const failReason = (result as any).failReason
        || ((result as TPromptResult).validatorFailed ? `Step "${step.id}" output validation failed after ${10} attempts` : `Step "${step.id}" returned no response from model`);

      if ((debugCtx as any).ui) {
        (debugCtx.ui as any).notify(`Pipeline FAILED: ${failReason}`, "error");
        (debugCtx.ui as any).setStatus("pipeliner", `FAILED: ${step.id}`);
      }

      if (isDebug) {
        debugLog(`[ERROR] PIPELINE FAILURE: ${failReason} — stopping pipeline immediately`);
        debugLogSection("PIPELINE EXECUTION END (FAILED)");
      }

      const endTime = Date.now();
      return {
        steps: stepsResults,
        totalDurationMs: endTime - startTime,
        startTime,
        endTime,
        pipelinePath: basePath,
        failed: true,
        failReason,
      };
    }

    if ((debugCtx as any).ui) {
      const escaped = (result as TPromptResult).escaped;
      const suffix = escaped !== undefined ? " (skipped — input escape condition matched)" : "";
      (debugCtx.ui as any).notify(`Step "${step.id}" [${i + 1}/${pipeline.length}] done${suffix}`, "info");
    }

    if ((result as TPromptResult).escaped === undefined && "output" in result) {
      variables[`${step.id}:output`] = (result as any).output;
      if (isDebug) {
        const actualOutput = String((result as any).output || "");
        const outputPreview = actualOutput.length > 500 ? `${actualOutput.substring(0, 500)}... [truncated]` : actualOutput;
        debugLog(`Variable set: ${step.id}:output (${actualOutput.length} chars)`);
        debugLog(`Output preview: ${outputPreview}`);
      }
    } else if ((result as TPromptResult).escaped !== undefined) {
      if (isDebug) {
        debugLog(`Skipped step "${step.id}" — input escape condition matched, no variable set`);
      }
    } else {
      if (isDebug) {
        debugLog(`Step "${step.id}" (${step.type}) completed — no output variable set`);
      }
    }
  }

  const endTime = Date.now();

  if (isDebug) {
    debugLogSection("PIPELINE EXECUTION END");
    debugLog(`Total duration: ${endTime - startTime}ms`);
  }

  return {
    steps: stepsResults,
    totalDurationMs: endTime - startTime,
    startTime,
    endTime,
    pipelinePath: basePath,
  };
}

interface TPromptResult extends ExecutionStepResult {
  escaped?: any;
  output?: string;
  modelFailed?: boolean;
}

export async function executeStep(
  step: PipelineStep,
  basePath: string,
  variables: VariableValue,
  debugCtx: any,
  parentScope: string = "",
  breadcrumb: string = ""
): Promise<ExecutionStepResult> {
  const isDebug = !!(debugCtx as any).isDebug;

  switch (step.type) {
    case "prompt": {
      const promptStep = step as TPromptStep;
      const fullPath = breadcrumb ? `${breadcrumb} -> ${step.id}` : step.id;
      if ((debugCtx as any).breadcrumbState) (debugCtx as any).breadcrumbState.current = fullPath;
      if ((debugCtx as any).ui) {
        (debugCtx.ui as any).setWorkingMessage(fullPath);
        (debugCtx.ui as any).setStatus("pipeliner", fullPath);
      }
      if (isDebug) debugLog(`Running: ${fullPath}`);
      if (isDebug) {
        debugLog(`Prompt step config:`);
        debugLog(`  id: ${step.id}`);
        debugLog(`  path: ${promptStep.path}`);
        if (promptStep.tools !== undefined) {
          debugLog(`  tools: [${promptStep.tools.join(", ")}]`);
        }
        if (promptStep.inputEscapeCondition !== undefined && promptStep.inputEscapeCondition.length > 0) {
          debugLog(`  input escape condition: "${promptStep.inputEscapeCondition}"`);
        }
        const p = step as any;
        if (p.prepend) {
          const prependStr = Array.isArray(p.prepend) ? p.prepend.join("\n") : p.prepend;
          debugLog(`  prepend: ${prependStr.substring(0, 200)}${prependStr.length > 200 ? "..." : ""}`);
        }
        if (p.append) {
          const appendStr = Array.isArray(p.append) ? p.append.join("\n") : p.append;
          debugLog(`  append (template): ${appendStr.substring(0, 200)}${appendStr.length > 200 ? "..." : ""}`);
        }
      }

      let stepModel = (debugCtx as any).model;
      if (promptStep.model) {
        const slash = promptStep.model.indexOf("/");
        const provider = promptStep.model.slice(0, slash);
        const modelId = promptStep.model.slice(slash + 1);
        const registry = (debugCtx as any).modelRegistry;
        const resolved = registry?.find(provider, modelId);

        if (!resolved) {
          const msg = `(model error: "${promptStep.model}" not found in model catalog)`;
          if (isDebug) debugLog(`Prompt "${step.id}" FAILED: ${msg}`);
          return {
            stepId: step.id,
            output: msg,
            modelFailed: true,
            escaped: undefined as any,
            promptUsed: "",
            variableResolutions: [],
            timestamp: Date.now(),
          };
        }
        if (registry.hasConfiguredAuth && !registry.hasConfiguredAuth(resolved)) {
          const msg = `(model error: no credentials configured for "${promptStep.model}")`;
          if (isDebug) debugLog(`Prompt "${step.id}" FAILED: ${msg}`);
          return {
            stepId: step.id,
            output: msg,
            modelFailed: true,
            escaped: undefined as any,
            promptUsed: "",
            variableResolutions: [],
            timestamp: Date.now(),
          };
        }

        stepModel = resolved;
      }

      if (isDebug) {
        const source = promptStep.model ? "override" : "default";
        const label = stepModel ? `${stepModel.provider}/${stepModel.id}` : "(none configured)";
        debugLog(`Prompt "${step.id}" model: ${label} [${source}]`);
      }

      const result = await executePrompt(step, basePath, variables, debugCtx, stepModel);

      if ((result as any).escaped) {
        if (isDebug) {
          debugLog(`Prompt step "${step.id}" SKIPPED: input escape condition matched`);
          const pu = result.promptUsed || "";
          debugLog(`  prompt used (${pu.length} chars):\n${pu}`);
        }

        return {
          stepId: step.id,
          escaped: (result as any).escaped,
          output: "",
          promptUsed: result.promptUsed || "",
          variableResolutions: [],
          selectedPrompt: result.selectedPrompt,
          timestamp: Date.now(),
        };
      }

      if ((result as any).modelFailed) {
        if (isDebug) {
          debugLog(`Prompt step "${step.id}" FAILED: model returned no response`);
        }

        return {
          stepId: step.id,
          output: result.output || "(no response from model)",
          modelFailed: true,
          escaped: undefined as any,
          promptUsed: result.promptUsed || "",
          variableResolutions: [],
          selectedPrompt: result.selectedPrompt,
          timestamp: Date.now(),
        };
      }

      if ((result as any).validatorFailed) {
        if (isDebug) {
          debugLog(`Prompt step "${step.id}" FAILED: output validation exhausted after ${10} attempts`);
        }

        return {
          stepId: step.id,
          output: result.output || "",
          validatorFailed: true,
          escaped: undefined as any,
          promptUsed: result.promptUsed || "",
          variableResolutions: [],
          selectedPrompt: result.selectedPrompt,
          timestamp: Date.now(),
        };
      }

      if (isDebug) {
        debugLog(`Prompt step completed:`);
        const ou = result.output || "";
        debugLog(`  model output (${ou.length} chars):\n${ou}`);
        debugLog(`  prompt used (${(result.promptUsed || "").length} chars):\n${result.promptUsed}`);
        debugLog(`  selected prompt file: ${result.selectedPrompt || "unknown"}`);
      }

      return {
        stepId: step.id,
        output: result.output || "",
        escaped: undefined as any,
        promptUsed: result.promptUsed || "",
        variableResolutions: [],
        selectedPrompt: result.selectedPrompt,
        timestamp: Date.now(),
      };
    }

    case "python": {
      const pythonStep = step as PythonStep;
      const fullPath = breadcrumb ? `${breadcrumb} -> ${step.id}` : step.id;
      if ((debugCtx as any).breadcrumbState) (debugCtx as any).breadcrumbState.current = fullPath;
      if ((debugCtx as any).ui) {
        (debugCtx.ui as any).setWorkingMessage(fullPath);
        (debugCtx.ui as any).setStatus("pipeliner", fullPath);
      }
      if (isDebug) debugLog(`Running: ${fullPath}`);

      // Resolve input field and check escape condition before execution (separate from args)
      if (pythonStep.input && pythonStep.inputEscapeCondition) {
        let resolvedInput = resolveVariablesInString(pythonStep.input, variables);
        debugLog(`Python "${step.id}" input: ${JSON.stringify(resolvedInput)} (${resolvedInput.length} chars)`);
        if (resolvedInput.includes(pythonStep.inputEscapeCondition)) {
          debugLog(`  Python step SKIPPED — inputEscapeCondition "${pythonStep.inputEscapeCondition}" matched`);
          return {
            stepId: step.id,
            file: pythonStep.file,
            command: pythonStep.command,
            args: pythonStep.args,
            output: "",
            exitCode: 0,
            escaped: true,
            inputResolutions: [{ original: pythonStep.input, resolved: resolvedInput }],
            timestamp: Date.now(),
          } as PythonCallResult;
        }
      }

      if (isDebug) {
        debugLog(`Python step config:`);
        debugLog(`  command: ${pythonStep.command}`);
        debugLog(`  file: ${pythonStep.file || "(none)"}`);
        debugLog(`  args: ${(pythonStep.args || []).join(" ")}`);
      }

      const timeoutValue = typeof (pythonStep as any).timeout === "number" ? pythonStep.timeout : 120;
      const debugCtxWithPipeline = { ...debugCtx, pipelinePath: basePath, file: pythonStep.file || undefined, variables, timeout: timeoutValue };
      const result = await executePython(pythonStep.command, pythonStep.file, pythonStep.args, debugCtxWithPipeline);

      if (isDebug) {
        debugLog(`Python step completed:`);
        debugLog(`  output (${(result.output || "").length} chars):\n${result.output}`);
      }

      return {
        stepId: step.id,
        file: pythonStep.file,
        command: pythonStep.command,
        args: pythonStep.args,
        output: result.output,
        exitCode: result.exitCode,
        escaped: (result as any)._escaped ? true : undefined,
        timedOut: (result as any)._timedOut ? true : undefined,
        timestamp: Date.now(),
      } as PythonCallResult;
    }

    case "bash": {
      const bashStep = step as BashStep;
      const fullPath = breadcrumb ? `${breadcrumb} -> ${step.id}` : step.id;
      if ((debugCtx as any).breadcrumbState) (debugCtx as any).breadcrumbState.current = fullPath;
      if ((debugCtx as any).ui) {
        (debugCtx.ui as any).setWorkingMessage(fullPath);
        (debugCtx.ui as any).setStatus("pipeliner", fullPath);
      }
      if (isDebug) debugLog(`Running: ${fullPath}`);

      // Resolve input field and check escape condition before execution (separate from args)
      if (bashStep.input && bashStep.inputEscapeCondition) {
        let resolvedInput = resolveVariablesInString(bashStep.input, variables);
        debugLog(`Bash "${step.id}" input: ${JSON.stringify(resolvedInput)} (${resolvedInput.length} chars)`);
        if (resolvedInput.includes(bashStep.inputEscapeCondition)) {
          debugLog(`  Bash step SKIPPED — inputEscapeCondition "${bashStep.inputEscapeCondition}" matched`);
          return {
            stepId: step.id,
            command: bashStep.command,
            args: bashStep.args,
            output: "",
            exitCode: 0,
            escaped: true,
            inputResolutions: [{ original: bashStep.input, resolved: resolvedInput }],
            timestamp: Date.now(),
          } as BashCallResult;
        }
      }

      if (isDebug) {
        debugLog(`Bash step config:`);
        debugLog(`  command: ${bashStep.command}`);
        debugLog(`  args: ${(bashStep.args || []).join(" ")}`);
      }

      const timeoutValue = typeof (bashStep as any).timeout === "number" ? bashStep.timeout : 120;
      const debugCtxWithVariables = { ...debugCtx, variables, timeout: timeoutValue };
      const result = await executeBash(bashStep.command, bashStep.args, debugCtxWithVariables);

      if (isDebug) {
        debugLog(`Bash step completed:`);
        debugLog(`  output (${(result.output || "").length} chars):\n${result.output}`);
      }

      return {
        stepId: step.id,
        command: bashStep.command,
        args: bashStep.args,
        output: result.output,
        exitCode: result.exitCode,
        escaped: (result as any)._escaped ? true : undefined,
        timedOut: (result as any)._timedOut ? true : undefined,
        timestamp: Date.now(),
      } as BashCallResult;
    }

    case "loop": {
      const loopStep = step as any;
      if (isDebug) {
        debugLog(`Loop step config:`);
        debugLog(`  max iterations: ${loopStep.max}`);
        debugLog(`  output escape condition: ${JSON.stringify(loopStep.outputEscapeCondition ?? null)}`);
        if (loopStep.input && loopStep.inputEscapeCondition) {
          debugLog(`  input field set, inputEscapeCondition: "${loopStep.inputEscapeCondition}"`);
        } else if (loopStep.input) {
          debugLog(`  input field set but no inputEscapeCondition`);
        }
        debugLog(`  children count: ${loopStep.children?.length || 0}`);
      }

      const childScope = parentScope ? `${parentScope}:${step.id}` : step.id;
      const loopResult = await executeLoop(step as any, basePath, variables, debugCtx, executeStep, childScope, breadcrumb);

      if (isDebug) {
        debugLog(`Loop step completed:`);
        debugLog(`  iterations: ${loopResult.iterations}`);
        debugLog(`  stopped because: ${loopResult.stoppedBecause}`);
        const actualChildCount = (loopResult.childrenResults ?? []).filter((r: any) => !r._inputDisplayOnly).length;
        debugLog(`  children results count: ${actualChildCount}`);
        if (loopResult.summary !== undefined) {
          debugLog(`  summary (${loopResult.summary.length} chars): ${loopResult.summary.substring(0, 200)}`);
        }
        if (loopResult.failed) {
          debugLog(`  loop failed: ${loopResult.failReason}`);
        }
      }

      return {
        stepId: step.id,
        iterations: loopResult.iterations,
        stoppedBecause: loopResult.stoppedBecause,
        childrenResults: loopResult.childrenResults,
        timestamp: Date.now(),
        ...(loopResult.summary !== undefined ? { summary: loopResult.summary } : {}),
        ...(loopResult.failed ? { failed: true, failReason: loopResult.failReason } : {}),
      } as any;
    }

    default:
      throw new Error(`Unknown step type: ${(step as any).type}`);
  }
}
