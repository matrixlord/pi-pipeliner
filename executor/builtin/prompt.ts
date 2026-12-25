import type { StepExecutor } from "../registry.js";
import { validateAppendOrPrepend, validateModelField, validateSkills, validateVariableRefs, resolvePromptPath, resolveScriptPath } from "../../pipeline/helpers.js";
import { debugLog } from "../../debug-logger.js";
import * as fs from "fs";
import { resolveModel } from "./model.js";
import { summarizeWithPrompt, validatePromptSummaryConfig, THINKING_LEVELS } from "./prompt-summary.js";

const label = (step: any, loopId?: string) =>
  loopId ? `Prompt step "${step.id}" in loop "${loopId}"` : `Prompt step "${step.id}"`;

export const promptExecutor: StepExecutor = {
  type: "prompt",

  validateSummaryConfig: validatePromptSummaryConfig,

  summarize: summarizeWithPrompt,

  validate(step, ctx) {
    const p = label(step, ctx.loopId);
    if (!step.path || typeof step.path !== "string") return `${p} missing or invalid path`;
    if (step.append !== undefined) {
      const err = validateAppendOrPrepend(step.append, step.id, "append", ctx.loopId);
      if (err) return err;
    }
    if (step.prepend !== undefined) {
      const err = validateAppendOrPrepend(step.prepend, step.id, "prepend", ctx.loopId);
      if (err) return err;
    }
    if ("tools" in step) {
      if (!Array.isArray(step.tools)) return `${p}: tools must be an array of strings`;
      for (const tool of step.tools) {
        if (typeof tool !== "string" || !tool.trim()) return `${p}: each entry in tools must be a non-empty string`;
      }
    }
    if ("skills" in step) {
      const err = validateSkills(step.skills, step.id, ctx.loopId);
      if (err) return err;
    }
    if ("retry" in step && (!Number.isInteger(step.retry) || step.retry <= 0)) {
      return `${p}: retry must be a positive integer`;
    }
    if ("validator" in step && (typeof step.validator !== "string" || !step.validator.trim())) {
      return `${p}: validator must be a non-empty string`;
    }
    if ("model" in step) {
      const err = validateModelField(step.model, step.id, ctx.loopId);
      if (err) return err;
    }
    if ("effort" in step && !THINKING_LEVELS.includes(step.effort)) {
      return `${p}: effort must be one of ${THINKING_LEVELS.join(", ")}`;
    }
    return null;
  },

  resolve(step, ctx) {
    const p = label(step, ctx.loopId);
    if (!step.path.endsWith(".md")) {
      ctx.errors.push(`${p}: path must end with .md extension: ${step.path}`);
    }
    const resolvedPath = resolvePromptPath(step.path, ctx.basePath);
    if (!fs.existsSync(resolvedPath)) {
      ctx.errors.push(`${p}: prompt file not found: ${resolvedPath}`);
    }
    if (step.append) validateVariableRefs(step.append, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.prepend) validateVariableRefs(step.prepend, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.input) validateVariableRefs(step.input, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.validator) {
      const resolvedValidator = resolveScriptPath(step.validator, ctx.basePath);
      if (!fs.existsSync(resolvedValidator)) {
        ctx.errors.push(`${p}: validator script not found: ${resolvedValidator}`);
      } else {
        step.validator = resolvedValidator;
      }
    }
  },

  async execute(step, ctx) {
    const { executePrompt } = await import("../prompt.js");
    const { debugCtx, isDebug, variables, basePath } = ctx;
    if (isDebug) {
      debugLog(`Prompt step config:`);
      debugLog(`  id: ${step.id}`);
      debugLog(`  path: ${step.path}`);
      if (step.tools !== undefined) {
        debugLog(`  tools: [${step.tools.join(", ")}]`);
      }
      if (step.skills !== undefined) {
        debugLog(`  skills: [${step.skills.join(", ")}]`);
      }
      if (step.effort !== undefined) {
        debugLog(`  effort: ${step.effort}`);
      }
      if (step.inputEscapeCondition !== undefined && step.inputEscapeCondition.length > 0) {
        debugLog(`  input escape condition: "${step.inputEscapeCondition}"`);
      }
      if (step.prepend) {
        const prependStr = Array.isArray(step.prepend) ? step.prepend.join("\n") : step.prepend;
        debugLog(`  prepend: ${prependStr.substring(0, 200)}${prependStr.length > 200 ? "..." : ""}`);
      }
      if (step.append) {
        const appendStr = Array.isArray(step.append) ? step.append.join("\n") : step.append;
        debugLog(`  append (template): ${appendStr.substring(0, 200)}${appendStr.length > 200 ? "..." : ""}`);
      }
    }

    const failure = (output: string, modelError: string) => ({
      stepId: step.id,
      output,
      modelFailed: true,
      modelError,
      escaped: undefined as any,
      promptUsed: "",
      variableResolutions: [],
      timestamp: Date.now(),
    });

    const resolution = resolveModel(step.model, debugCtx);
    if (resolution.error) {
      const msg = `(model error: ${resolution.error})`;
      if (isDebug) debugLog(`Prompt "${step.id}" FAILED: ${msg}`);
      return failure(msg, resolution.error);
    }
    const stepModel = resolution.model;

    if (isDebug) {
      const source = step.model ? "override" : "default";
      const modelLabel = stepModel ? `${stepModel.provider}/${stepModel.id}` : "(none configured)";
      debugLog(`Prompt "${step.id}" model: ${modelLabel} [${source}]`);
    }

    const result: any = await executePrompt(step, basePath, variables, debugCtx, stepModel, ctx.usage);

    if (result.escaped) {
      if (isDebug) {
        debugLog(`Prompt step "${step.id}" SKIPPED: input escape condition matched`);
        const pu = result.promptUsed || "";
        debugLog(`  prompt used (${pu.length} chars):\n${pu}`);
      }
      return {
        stepId: step.id,
        escaped: result.escaped,
        output: "",
        promptUsed: result.promptUsed || "",
        variableResolutions: [],
        selectedPrompt: result.selectedPrompt,
        timestamp: Date.now(),
      };
    }

    if (result.modelFailed) {
      if (isDebug) {
        debugLog(`Prompt step "${step.id}" FAILED: ${result.modelError || "model returned no response"}`);
        debugLog(`  prompt used (${(result.promptUsed || "").length} chars):\n${result.promptUsed}`);
      }
      return {
        stepId: step.id,
        output: result.output || "(no response from model)",
        modelFailed: true,
        modelError: result.modelError,
        escaped: undefined as any,
        promptUsed: result.promptUsed || "",
        variableResolutions: [],
        selectedPrompt: result.selectedPrompt,
        timestamp: Date.now(),
      };
    }

    if (result.validatorFailed) {
      if (isDebug) {
        debugLog(`Prompt step "${step.id}" FAILED: output validation exhausted after ${10} attempts`);
        debugLog(`  prompt used (${(result.promptUsed || "").length} chars):\n${result.promptUsed}`);
      }
      return {
        stepId: step.id,
        output: result.output || "",
        validatorFailed: true,
        cutOff: result.cutOff,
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
      cutOff: result.cutOff,
      escaped: undefined as any,
      promptUsed: result.promptUsed || "",
      variableResolutions: [],
      selectedPrompt: result.selectedPrompt,
      timestamp: Date.now(),
    };
  },
};
