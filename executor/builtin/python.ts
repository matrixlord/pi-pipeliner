import type { StepExecutor } from "../registry.js";
import { validateVariableRefs, resolveScriptPath } from "../../pipeline/helpers.js";
import { debugLog } from "../../debug-logger.js";
import * as fs from "fs";

const label = (step: any, loopId?: string) =>
  loopId ? `Python step "${step.id}" in loop "${loopId}"` : `Python step "${step.id}"`;

export const pythonExecutor: StepExecutor = {
  type: "python",

  validate(step, ctx) {
    const p = label(step, ctx.loopId);
    if (!step.command || typeof step.command !== "string") return `${p}: missing or invalid command`;
    if (!step.file || typeof step.file !== "string") return `${p}: missing or invalid file`;
    if ("timeout" in step && (!Number.isInteger(step.timeout) || step.timeout <= 0)) {
      return `${p}: timeout must be a positive integer`;
    }
    return null;
  },

  resolve(step, ctx) {
    const p = label(step, ctx.loopId);
    if (!step.file || !step.file.trim()) {
      ctx.errors.push(`${p}: file cannot be empty`);
    } else {
      const resolvedScript = resolveScriptPath(step.file, ctx.basePath);
      if (!fs.existsSync(resolvedScript)) {
        ctx.errors.push(`${p}: script file not found: ${resolvedScript}`);
      } else {
        step.file = resolvedScript;
      }
    }
    if (step.args) {
      for (const arg of step.args) {
        validateVariableRefs(arg, step.id, ctx.errors, ctx.allScopedPaths);
      }
    }
    if (step.input) validateVariableRefs(step.input, step.id, ctx.errors, ctx.allScopedPaths);
  },

  async execute(step, ctx) {
    const { executePython } = await import("../python.js");
    const { resolveVariablesInString } = await import("../prompt.js");
    const { debugCtx, isDebug, variables, basePath } = ctx;

    if (step.input && step.inputEscapeCondition) {
      const resolvedInput = resolveVariablesInString(step.input, variables);
      debugLog(`Python "${step.id}" input: ${JSON.stringify(resolvedInput)} (${resolvedInput.length} chars)`);
      if (resolvedInput.includes(step.inputEscapeCondition)) {
        debugLog(`  Python step SKIPPED — inputEscapeCondition "${step.inputEscapeCondition}" matched`);
        return {
          stepId: step.id,
          file: step.file,
          command: step.command,
          args: step.args,
          output: "",
          exitCode: 0,
          escaped: true,
          inputResolutions: [{ original: step.input, resolved: resolvedInput }],
          timestamp: Date.now(),
        };
      }
    }

    if (isDebug) {
      debugLog(`Python step config:`);
      debugLog(`  command: ${step.command}`);
      debugLog(`  file: ${step.file || "(none)"}`);
      debugLog(`  args: ${(step.args || []).join(" ")}`);
    }

    const timeoutValue = typeof step.timeout === "number" ? step.timeout : 120;
    const result: any = await executePython(step.command, step.file, step.args, { ...debugCtx, pipelinePath: basePath, file: step.file || undefined, variables, timeout: timeoutValue });

    if (isDebug) {
      debugLog(`Python step completed:`);
      debugLog(`  output (${(result.output || "").length} chars):\n${result.output}`);
    }

    return {
      stepId: step.id,
      file: step.file,
      command: step.command,
      args: step.args,
      output: result.output,
      exitCode: result.exitCode,
      escaped: result._escaped ? true : undefined,
      timedOut: result._timedOut ? true : undefined,
      timestamp: Date.now(),
    };
  },
};
