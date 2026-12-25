import { getExecutor, type StepExecutor, type ValidationHelpers } from "../registry.js";
import { validateVariableRefs, resolvePromptPath, resolveScriptPath } from "../../pipeline/helpers.js";
import { debugLog } from "../../debug-logger.js";
import { withEventFields } from "../../event-log.js";
import { DEFAULT_SUMMARY_TYPE } from "../loop-summary-utils.js";
import { waitExecutor } from "./wait.js";
import * as fs from "fs";

const label = (step: any, loopId?: string) =>
  loopId ? `Loop step "${step.id}" (nested in "${loopId}")` : `Loop step "${step.id}"`;

const LEGACY_SUMMARY_FIELDS = ["summarize", "summaryWordLimit", "summaryPromptPath", "summaryValidator"];

function validateSummary(summary: any, loopId: string, p: string, helpers: ValidationHelpers): string | null {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
    return `${p}: summary must be an object`;
  }
  if ("type" in summary && (typeof summary.type !== "string" || !summary.type.trim())) {
    return `${p}: summary.type must be a non-empty string`;
  }
  if ("path" in summary && (typeof summary.path !== "string" || !summary.path.endsWith(".md"))) {
    return `${p}: summary.path must be a non-empty string ending with .md`;
  }
  if ("validator" in summary && (typeof summary.validator !== "string" || !summary.validator.trim())) {
    return `${p}: summary.validator must be a non-empty string`;
  }
  if ("wordLimit" in summary && (!Number.isInteger(summary.wordLimit) || summary.wordLimit <= 0)) {
    return `${p}: summary.wordLimit must be a positive integer`;
  }
  const type = summary.type ?? DEFAULT_SUMMARY_TYPE;
  const executor = getExecutor(type);
  if (!executor?.summarize) {
    return `${p}: summary.type "${type}" has no executor that supports summaries`;
  }
  return executor.validateSummaryConfig?.(summary, { helpers, loopId }) ?? null;
}

function missingOutput(child: any): string | null {
  const executor = getExecutor(child.type);
  if (executor === waitExecutor) return "a wait step";
  if (executor === loopExecutor && !child.summary) return "a loop without summary";
  return null;
}

export const loopExecutor: StepExecutor = {
  type: "loop",
  container: true,

  validate(step, ctx) {
    const p = label(step, ctx.loopId);
    if (!Number.isInteger(step.max) || step.max <= 0) return `${p} max must be a positive integer`;
    if (!Array.isArray(step.children) || step.children.length === 0) return `${p} children must be a non-empty array`;
    if ("isolated" in step && typeof step.isolated !== "boolean") return `${p} isolated must be a boolean`;
    if ("greedy" in step && typeof step.greedy !== "boolean") return `${p} greedy must be a boolean`;

    const oec = step.outputEscapeCondition;
    if (!oec || typeof oec !== "object" || Array.isArray(oec)) {
      return `${p} outputEscapeCondition must be a non-null, non-array object`;
    }
    const oecEntries = Object.entries(oec);
    if (oecEntries.length === 0) return `${p} outputEscapeCondition must have at least one entry`;
    const childIds = new Set(step.children.map((c: any) => c.id));
    for (const [key, val] of oecEntries) {
      if (typeof key !== "string" || !key.trim()) return `${p} outputEscapeCondition: keys must be non-empty strings`;
      if (typeof val !== "string" || !(val as string).trim()) return `${p} outputEscapeCondition["${key}"]: value must be a non-empty string`;
      if (!childIds.has(key)) return `${p} outputEscapeCondition["${key}"]: no direct child step with this id`;
    }

    for (const legacy of LEGACY_SUMMARY_FIELDS) {
      if (legacy in step) return `${p}: ${legacy} is no longer supported; use the summary object`;
    }
    if ("summary" in step) {
      const err = validateSummary(step.summary, step.id, p, ctx.helpers);
      if (err) return err;
    }
    const childError = ctx.validateChildren(step.children, step.id);
    if (childError) return childError;

    if (step.input && step.inputEscapeCondition) return null;
    for (const child of step.children) {
      const missing = Object.hasOwn(oec, child.id) ? missingOutput(child) : null;
      if (missing) return `${p} outputEscapeCondition["${child.id}"]: ${missing} has no output, so the loop can never end`;
    }
    return null;
  },

  resolve(step, ctx) {
    if (!ctx.loopId && step.input) {
      validateVariableRefs(step.input, step.id, ctx.errors, ctx.allScopedPaths);
    }
    if (step.summary?.path) {
      const resolvedSummaryPath = resolvePromptPath(step.summary.path, ctx.basePath);
      if (!fs.existsSync(resolvedSummaryPath)) {
        ctx.errors.push(`Loop step "${step.id}": summary.path file not found: ${resolvedSummaryPath}`);
      } else {
        step.summary.path = resolvedSummaryPath;
      }
    }
    if (step.summary?.validator) {
      const resolvedValidator = resolveScriptPath(step.summary.validator, ctx.basePath);
      if (!fs.existsSync(resolvedValidator)) {
        ctx.errors.push(`Loop step "${step.id}": summary.validator script not found: ${resolvedValidator}`);
      } else {
        step.summary.validator = resolvedValidator;
      }
    }
    ctx.resolveChildren(step.children, step.id);
  },

  async execute(step, ctx) {
    const { executeLoop } = await import("../loop.js");
    const { debugCtx, isDebug, variables, basePath, parentScope, breadcrumb } = ctx;

    if (isDebug) {
      debugLog(`Loop step config:`);
      debugLog(`  max iterations: ${step.max}`);
      debugLog(`  output escape condition: ${JSON.stringify(step.outputEscapeCondition ?? null)}`);
      if (step.input && step.inputEscapeCondition) {
        debugLog(`  input field set, inputEscapeCondition: "${step.inputEscapeCondition}"`);
      } else if (step.input) {
        debugLog(`  input field set but no inputEscapeCondition`);
      }
      debugLog(`  children count: ${step.children?.length || 0}`);
    }

    const childScope = parentScope ? `${parentScope}:${step.id}` : step.id;
    const loopResult: any = await withEventFields({ iteration: undefined }, () => executeLoop(step, basePath, variables, debugCtx, ctx.executeStep, childScope, breadcrumb));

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
      ...(loopResult.cutOffSummaries.length > 0 ? { cutOffSummaries: loopResult.cutOffSummaries } : {}),
      ...(loopResult.failed ? { failed: true, failReason: loopResult.failReason } : {}),
    };
  },
};
