import type { PipelineStep } from "./types.js";
import { getExecutor, isContainerType, listExecutors } from "../executor/registry.js";
import { registerBuiltinExecutors } from "../executor/builtin/index.js";

import * as helpers from "./helpers.js";
import { findPipelineFile } from "../utils.js";

export { extractVariables } from "./helpers.js";

registerBuiltinExecutors();

export function parsePipeline(content: string): {
  success: boolean;
  pipeline?: PipelineStep[];
  error?: string;
} {
  try {
    const parsed = JSON.parse(content);

    if (!Array.isArray(parsed)) {
      return {
        success: false,
        error: "Pipeline must be a JSON array",
      };
    }

    if (parsed.length === 0) {
      return {
        success: false,
        error: "Pipeline cannot be empty",
      };
    }

    const pipeline = parsed as PipelineStep[];

    for (const step of pipeline) {
      const error = validateStep(step);
      if (error) return { success: false, error };
    }

    const uniquenessCheck = checkScopedUniqueness(pipeline, "top-level steps");
    if (!uniquenessCheck.success) {
      return { success: false, error: uniquenessCheck.error };
    }

    return { success: true, pipeline };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
}

function validateStep(step: any, loopId?: string): string | null {
  if (!step || !step.id || typeof step.id !== "string") {
    return loopId
      ? `Missing or invalid id in child of loop "${loopId}": ${JSON.stringify(step)}`
      : `Missing or invalid id in step: ${JSON.stringify(step)}`;
  }

  const executor = step.type ? getExecutor(step.type) : undefined;
  if (!executor) {
    const known = listExecutors().map((e) => e.type).join(", ");
    return loopId
      ? `Invalid type in child step "${step.id}" of loop "${loopId}": ${step.type} (known types: ${known})`
      : `Invalid type in step "${step.id}": ${step.type} (known types: ${known})`;
  }

  for (const field of ["input", "inputEscapeCondition"]) {
    if (field in step && typeof step[field] !== "string") {
      return loopId
        ? `Step "${step.id}" in loop "${loopId}": ${field} must be a string`
        : `${executor.type} step "${step.id}": ${field} must be a string`;
    }
  }

  if ("inputEscapeCondition" in step && !step.inputEscapeCondition.trim()) {
    return loopId
      ? `Step "${step.id}" in loop "${loopId}": inputEscapeCondition cannot be empty or whitespace-only`
      : `${executor.type} step "${step.id}": inputEscapeCondition cannot be empty or whitespace-only`;
  }

  if ("async" in step && typeof step.async !== "boolean") {
    return loopId
      ? `Step "${step.id}" in loop "${loopId}": async must be a boolean`
      : `${executor.type} step "${step.id}": async must be a boolean`;
  }

  if ("persistOnFailure" in step && typeof step.persistOnFailure !== "boolean") {
    return loopId
      ? `Step "${step.id}" in loop "${loopId}": persistOnFailure must be a boolean`
      : `${executor.type} step "${step.id}": persistOnFailure must be a boolean`;
  }

  if (!executor.validate) return null;
  return executor.validate(step, { helpers, loopId, validateChildren });
}

function validateChildren(children: any[], loopId: string): string | null {
  for (const child of children) {
    const error = validateStep(child, loopId);
    if (error) return error;
  }
  return null;
}

function checkScopedUniqueness(steps: PipelineStep[], context: string): { success: boolean; error?: string } {
  const ids = new Set<string>();
  for (const step of steps) {
    if (ids.has(step.id)) {
      return { success: false, error: `Duplicate id "${step.id}" in ${context}` };
    }
    ids.add(step.id);
    if (isContainerType(step.type) && Array.isArray((step as any).children)) {
      const childResult = checkScopedUniqueness((step as any).children, `children of loop "${step.id}"`);
      if (!childResult.success) return childResult;
    }
  }
  return { success: true };
}

function collectAllScopedPaths(steps: PipelineStep[], prefix: string = ""): Set<string> {
  const paths = new Set<string>();
  for (const step of steps) {
    const path = prefix ? `${prefix}:${step.id}` : step.id;
    paths.add(path);
    if (isContainerType(step.type) && Array.isArray((step as any).children)) {
      const nested = collectAllScopedPaths((step as any).children, path);
      for (const p of nested) paths.add(p);
    }
  }
  return paths;
}

export function validatePipeline(
  pipeline: PipelineStep[],
  basePath: string
): { success: boolean; errors?: string[] } {
  const allScopedPaths = collectAllScopedPaths(pipeline);
  const errors: string[] = [];
  const resolveHelpers = { ...helpers, findPipelineFile, parsePipeline, validatePipeline };

  const resolveSteps = (steps: PipelineStep[], loopId?: string) => {
    for (const step of steps) {
      getExecutor(step.type)?.resolve?.(step, {
        helpers: resolveHelpers,
        basePath,
        allScopedPaths,
        errors,
        loopId,
        resolveChildren: (children, parentId) => resolveSteps(children, parentId),
      });
    }
  };

  resolveSteps(pipeline);

  return { success: errors.length === 0, errors };
}
