import type { StepExecutor } from "../registry.js";
import { validateVariableRefs, resolveScriptPath } from "../../pipeline/helpers.js";
import { debugLog } from "../../debug-logger.js";
import * as fs from "fs";

const label = (step: any, loopId?: string) =>
  loopId ? `Bash step "${step.id}" in loop "${loopId}"` : `Bash step "${step.id}"`;

export const bashExecutor: StepExecutor = {
  type: "bash",

  validate(step, ctx) {
    const p = label(step, ctx.loopId);
    if (!step.command || typeof step.command !== "string") return `${p}: missing or invalid command`;
    if ("timeout" in step && (!Number.isInteger(step.timeout) || step.timeout <= 0)) {
      return `${p}: timeout must be a positive integer`;
    }
    return null;
  },

  resolve(step, ctx) {
    const p = label(step, ctx.loopId);
    if (step.args) {
      for (const arg of step.args) {
        validateVariableRefs(arg, step.id, ctx.errors, ctx.allScopedPaths);
      }
    }
    if (step.input) validateVariableRefs(step.input, step.id, ctx.errors, ctx.allScopedPaths);
    if (!step.command || !step.command.trim()) {
      ctx.errors.push(`${p}: command cannot be empty`);
      return;
    }
    const cmdRef = step.command;
    if (/\.(sh|py|js|ts)$/.test(cmdRef) || (cmdRef.includes("/") && !cmdRef.startsWith("{"))) {
      const resolvedScript = resolveScriptPath(cmdRef, ctx.basePath);
      if (!fs.existsSync(resolvedScript)) {
        ctx.errors.push(`${p}: script file not found: ${resolvedScript}`);
      } else {
        step.command = resolvedScript;
      }
    }
  },

  async execute(step, ctx) {
    const { executeBash } = await import("../bash.js");
    const { resolveVariablesInString } = await import("../prompt.js");
    const { debugCtx, isDebug, variables } = ctx;

    if (step.input && step.inputEscapeCondition) {
      const resolvedInput = resolveVariablesInString(step.input, variables);
      debugLog(`Bash "${step.id}" input: ${JSON.stringify(resolvedInput)} (${resolvedInput.length} chars)`);
      if (resolvedInput.includes(step.inputEscapeCondition)) {
        debugLog(`  Bash step SKIPPED — inputEscapeCondition "${step.inputEscapeCondition}" matched`);
        return {
          stepId: step.id,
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
      debugLog(`Bash step config:`);
      debugLog(`  command: ${step.command}`);
      debugLog(`  args: ${(step.args || []).join(" ")}`);
    }

    const timeoutValue = typeof step.timeout === "number" ? step.timeout : 120;
    const result: any = await executeBash(step.command, step.args, { ...debugCtx, variables, timeout: timeoutValue });

    if (isDebug) {
      debugLog(`Bash step completed:`);
      debugLog(`  output (${(result.output || "").length} chars):\n${result.output}`);
    }

    return {
      stepId: step.id,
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
