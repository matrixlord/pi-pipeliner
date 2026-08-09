import type { LoopStep, PipelineStep, PythonStep, BashStep, VariableValue } from "./types.js";
import * as fs from "fs";
import { dirname } from "path";

// This file lives one directory below the extension root (pipeline/parser.ts),
// so the extension root is one level up from this file's own directory.
const EXTENSION_BASE_PATH = dirname(dirname(new URL(import.meta.url).pathname));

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
      if (!step.id || typeof step.id !== "string") {
        return {
          success: false,
          error: `Missing or invalid id in step: ${JSON.stringify(step)}`,
        };
      }

      if (!step.type || !["prompt", "loop", "python", "bash"].includes(step.type)) {
        return {
          success: false,
          error: `Invalid type in step "${step.id}": ${step.type}`,
        };
      }

      switch (step.type) {
        case "prompt": {
          if (!step.path || typeof step.path !== "string") {
            return {
              success: false,
              error: `Prompt step "${step.id}" missing or invalid path`,
            };
          }
          if (step.append !== undefined) {
            const err = validateAppendOrPrepend(step.append, step.id, "append");
            if (err) return { success: false, error: err };
          }
          if (step.prepend !== undefined) {
            const err = validateAppendOrPrepend(step.prepend, step.id, "prepend");
            if (err) return { success: false, error: err };
          }
          if ("inputEscapeCondition" in step && typeof step.inputEscapeCondition === "string" && !step.inputEscapeCondition.trim()) {
            return { success: false, error: `Prompt step "${step.id}": inputEscapeCondition cannot be empty or whitespace-only` };
          }
          if ("tools" in step) {
            if (!Array.isArray((step as any).tools)) {
              return { success: false, error: `Prompt step "${step.id}": tools must be an array of strings` };
            }
            for (const tool of (step as any).tools) {
              if (typeof tool !== "string" || !tool.trim()) {
                return { success: false, error: `Prompt step "${step.id}": each entry in tools must be a non-empty string` };
              }
            }
          }
          if ("retry" in step) {
            const r = (step as any).retry;
            if (!Number.isInteger(r) || r <= 0) {
              return { success: false, error: `Prompt step "${step.id}": retry must be a positive integer` };
            }
          }
          if ("validator" in step) {
            const v = (step as any).validator;
            if (typeof v !== "string" || !v.trim()) {
              return { success: false, error: `Prompt step "${step.id}": validator must be a non-empty string` };
            }
          }
          if ("model" in step) {
            const err = validateModelField((step as any).model, step.id);
            if (err) return { success: false, error: err };
          }
          break;
        }

        case "loop": {
          if (typeof step.max !== "number" || step.max <= 0) {
            return {
              success: false,
              error: `Loop step "${step.id}" max must be a positive number`,
            };
          }
          if (!Array.isArray(step.children) || step.children.length === 0) {
            return {
              success: false,
              error: `Loop step "${step.id}" children must be a non-empty array`,
            };
          }
          {
            const oec = step.outputEscapeCondition;
            if (!oec || typeof oec !== "object" || Array.isArray(oec)) {
              return { success: false, error: `Loop step "${step.id}" outputEscapeCondition must be a non-null, non-array object` };
            }
            const oecEntries = Object.entries(oec);
            if (oecEntries.length === 0) {
              return { success: false, error: `Loop step "${step.id}" outputEscapeCondition must have at least one entry` };
            }
            const childIds = new Set(step.children.map((c: any) => c.id));
            for (const [key, val] of oecEntries) {
              if (typeof key !== "string" || !key.trim()) {
                return { success: false, error: `Loop step "${step.id}" outputEscapeCondition: keys must be non-empty strings` };
              }
              if (typeof val !== "string" || !(val as string).trim()) {
                return { success: false, error: `Loop step "${step.id}" outputEscapeCondition["${key}"]: value must be a non-empty string` };
              }
              if (!childIds.has(key)) {
                return { success: false, error: `Loop step "${step.id}" outputEscapeCondition["${key}"]: no direct child step with this id` };
              }
            }
          }
          if ("inputEscapeCondition" in step && typeof step.inputEscapeCondition === "string" && !step.inputEscapeCondition.trim()) {
            return { success: false, error: `Loop step "${step.id}": inputEscapeCondition cannot be empty or whitespace-only` };
          }
          if ("summarize" in step && typeof (step as any).summarize !== "boolean") {
            return { success: false, error: `Loop step "${step.id}": summarize must be a boolean when present` };
          }
          if ("summaryWordLimit" in step) {
            const wl = (step as any).summaryWordLimit;
            if (!Number.isInteger(wl) || wl <= 0) {
              return { success: false, error: `Loop step "${step.id}": summaryWordLimit must be a positive integer` };
            }
          }
          if ("summaryPromptPath" in step) {
            const sp = (step as any).summaryPromptPath;
            if (typeof sp !== "string" || !sp || !sp.endsWith(".md")) {
              return { success: false, error: `Loop step "${step.id}": summaryPromptPath must be a non-empty string ending with .md` };
            }
          }
          const childFieldsCheck = validateLoopChildren(step.children, step.id);
          if (!childFieldsCheck.success) {
            return { success: false, error: childFieldsCheck.error };
          }
          break;
        }

        case "python": {
          if (!step.command || typeof step.command !== "string") {
            return {
              success: false,
              error: `Python step "${step.id}" missing or invalid command`,
            };
          }
          if (!(step as any).file || typeof (step as any).file !== "string") {
            return {
              success: false,
              error: `Python step "${step.id}" missing or invalid file`,
            };
          }
          if ("inputEscapeCondition" in step && typeof step.inputEscapeCondition === "string" && !step.inputEscapeCondition.trim()) {
            return { success: false, error: `Python step "${step.id}": inputEscapeCondition cannot be empty or whitespace-only` };
          }
          if ("timeout" in step) {
            const t = step.timeout as any;
            if (!Number.isInteger(t) || t <= 0) {
              return { success: false, error: `Python step "${step.id}": timeout must be a positive integer` };
            }
          }
          break;
        }

        case "bash": {
          if (!step.command || typeof step.command !== "string") {
            return {
              success: false,
              error: `Bash step "${step.id}" missing or invalid command`,
            };
          }
          if ("inputEscapeCondition" in step && typeof step.inputEscapeCondition === "string" && !step.inputEscapeCondition.trim()) {
            return { success: false, error: `Bash step "${step.id}": inputEscapeCondition cannot be empty or whitespace-only` };
          }
          if ("timeout" in step) {
            const t = step.timeout as any;
            if (!Number.isInteger(t) || t <= 0) {
              return { success: false, error: `Bash step "${step.id}": timeout must be a positive integer` };
            }
          }
          break;
        }
      }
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

function validateLoopChildren(
  children: PipelineStep[],
  loopId: string
): { success: boolean; error?: string } {
  for (const child of children) {
    // Validate id and type for all children
    if (!child.id || typeof child.id !== "string") {
      return { success: false, error: `Missing or invalid id in child of loop "${loopId}": ${JSON.stringify(child)}` };
    }
    if (!child.type || !["prompt", "loop", "python", "bash"].includes(child.type)) {
      return { success: false, error: `Invalid type in child step "${child.id}" of loop "${loopId}": ${child.type}` };
    }

    // All child types: reject whitespace-only inputEscapeCondition
    if ("inputEscapeCondition" in child && typeof (child as any).inputEscapeCondition === "string" && !(child as any).inputEscapeCondition.trim()) {
      return { success: false, error: `Step "${child.id}" in loop "${loopId}": inputEscapeCondition cannot be empty or whitespace-only` };
    }

    if (child.type === "prompt") {
      if ((child as any).append !== undefined) {
        const err = validateAppendOrPrepend((child as any).append, child.id, "append", loopId);
        if (err) return { success: false, error: err };
      }
      if ((child as any).prepend !== undefined) {
        const err = validateAppendOrPrepend((child as any).prepend, child.id, "prepend", loopId);
        if (err) return { success: false, error: err };
      }
      if ("tools" in child) {
        if (!Array.isArray((child as any).tools)) {
          return { success: false, error: `Prompt step "${child.id}" in loop "${loopId}": tools must be an array of strings` };
        }
        for (const tool of (child as any).tools) {
          if (typeof tool !== "string" || !tool.trim()) {
            return { success: false, error: `Prompt step "${child.id}" in loop "${loopId}": each entry in tools must be a non-empty string` };
          }
        }
      }
      if ("retry" in child) {
        const r = (child as any).retry;
        if (!Number.isInteger(r) || r <= 0) {
          return { success: false, error: `Prompt step "${child.id}" in loop "${loopId}": retry must be a positive integer` };
        }
      }
      if ("validator" in child) {
        const v = (child as any).validator;
        if (typeof v !== "string" || !v.trim()) {
          return { success: false, error: `Prompt step "${child.id}" in loop "${loopId}": validator must be a non-empty string` };
        }
      }
      if ("model" in child) {
        const err = validateModelField((child as any).model, child.id, loopId);
        if (err) return { success: false, error: err };
      }
    } else if (child.type === "python") {
      const pythonChild = child as PythonStep;
      if (!pythonChild.command || typeof pythonChild.command !== "string") {
        return { success: false, error: `Python step "${child.id}" in loop "${loopId}": missing or invalid command` };
      }
      if (!pythonChild.file || typeof pythonChild.file !== "string") {
        return { success: false, error: `Python step "${child.id}" in loop "${loopId}": missing or invalid file` };
      }
      if ("timeout" in pythonChild) {
        const t = (pythonChild as any).timeout;
        if (!Number.isInteger(t) || t <= 0) {
          return { success: false, error: `Python step "${child.id}" in loop "${loopId}": timeout must be a positive integer` };
        }
      }
    } else if (child.type === "bash") {
      const bashChild = child as BashStep;
      if (!bashChild.command || typeof bashChild.command !== "string") {
        return { success: false, error: `Bash step "${child.id}" in loop "${loopId}": missing or invalid command` };
      }
      if ("timeout" in bashChild) {
        const t = (bashChild as any).timeout;
        if (!Number.isInteger(t) || t <= 0) {
          return { success: false, error: `Bash step "${child.id}" in loop "${loopId}": timeout must be a positive integer` };
        }
      }
    } else if (child.type === "loop") {
      const nestedLoop = child as LoopStep;
      // Structural requirements for nested loops
      if (typeof nestedLoop.max !== "number" || nestedLoop.max <= 0) {
        return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") max must be a positive number` };
      }
      if (!Array.isArray(nestedLoop.children) || nestedLoop.children.length === 0) {
        return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") children must be a non-empty array` };
      }
      {
        const oec = nestedLoop.outputEscapeCondition;
        if (!oec || typeof oec !== "object" || Array.isArray(oec)) {
          return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") outputEscapeCondition must be a non-null, non-array object` };
        }
        const oecEntries = Object.entries(oec);
        if (oecEntries.length === 0) {
          return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") outputEscapeCondition must have at least one entry` };
        }
        const childIds = new Set(nestedLoop.children.map((c: any) => c.id));
        for (const [key, val] of oecEntries) {
          if (typeof key !== "string" || !key.trim()) {
            return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") outputEscapeCondition: keys must be non-empty strings` };
          }
          if (typeof val !== "string" || !(val as string).trim()) {
            return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") outputEscapeCondition["${key}"]: value must be a non-empty string` };
          }
          if (!childIds.has(key)) {
            return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}") outputEscapeCondition["${key}"]: no direct child step with this id` };
          }
        }
      }
      if ("summarize" in nestedLoop && typeof (nestedLoop as any).summarize !== "boolean") {
        return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}"): summarize must be a boolean when present` };
      }
      if ("summaryWordLimit" in nestedLoop) {
        const wl = (nestedLoop as any).summaryWordLimit;
        if (!Number.isInteger(wl) || wl <= 0) {
          return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}"): summaryWordLimit must be a positive integer` };
        }
      }
      if ("summaryPromptPath" in nestedLoop) {
        const sp = (nestedLoop as any).summaryPromptPath;
        if (typeof sp !== "string" || !sp || !sp.endsWith(".md")) {
          return { success: false, error: `Loop step "${child.id}" (nested in "${loopId}"): summaryPromptPath must be a non-empty string ending with .md` };
        }
      }
      // Recurse into nested loop's children
      const nested = validateLoopChildren(nestedLoop.children, child.id);
      if (!nested.success) return nested;
    }
  }
  return { success: true };
}

function checkScopedUniqueness(steps: PipelineStep[], context: string): { success: boolean; error?: string } {
  const ids = new Set<string>();
  for (const step of steps) {
    if (ids.has(step.id)) {
      return { success: false, error: `Duplicate id "${step.id}" in ${context}` };
    }
    ids.add(step.id);
    if (step.type === "loop" && Array.isArray((step as any).children)) {
      const childResult = checkScopedUniqueness((step as any).children, `children of loop "${step.id}"`);
      if (!childResult.success) return childResult;
    }
  }
  return { success: true };
}

function isBuiltinVariable(id: string): boolean {
  const first = id.split(":")[0];
  return first === "user" || first === "project" || first === "agents_md" || first === "new";
}

function validateVariableRefs(
  str: string | string[],
  stepId: string,
  errors: string[],
  allScopedPaths: Set<string>
): void {
  const items = Array.isArray(str) ? str : [str];
  for (const item of items) {
    const vars = extractVariables(item);
    for (const varRef of vars) {
      if (!isBuiltinVariable(varRef.id) && !allScopedPaths.has(varRef.id)) {
        errors.push(`Unknown variable reference {${varRef.id}:${varRef.type}} in step "${stepId}"`);
      }
    }
  }
}

function validateAppendOrPrepend(
  value: string | string[],
  stepId: string,
  field: string,
  loopId?: string
): string | null {
  const prefix = loopId
    ? `Prompt step "${stepId}" in loop "${loopId}"`
    : `Prompt step "${stepId}"`;
  if (typeof value === "string") {
    if (value.length === 0) return `${prefix}: ${field} must be a non-empty string`;
    return null;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${prefix}: ${field} must be a non-empty array`;
    for (const item of value) {
      if (typeof item !== "string" || item.length === 0) {
        return `${prefix}: each element in ${field} must be a non-empty string`;
      }
    }
    return null;
  }
  return `${prefix}: ${field} must be a string or array of strings`;
}

function validateModelField(value: unknown, stepId: string, loopId?: string): string | null {
  const prefix = loopId
    ? `Prompt step "${stepId}" in loop "${loopId}"`
    : `Prompt step "${stepId}"`;
  if (typeof value !== "string" || !value.trim()) {
    return `${prefix}: model must be a non-empty string`;
  }
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) {
    return `${prefix}: model must be in "provider/model-id" form, got "${value}"`;
  }
  return null;
}

function collectAllScopedPaths(steps: PipelineStep[], prefix: string = ""): Set<string> {
  const paths = new Set<string>();
  for (const step of steps) {
    const path = prefix ? `${prefix}:${step.id}` : step.id;
    paths.add(path);
    if (step.type === "loop" && Array.isArray((step as LoopStep).children)) {
      const nested = collectAllScopedPaths((step as LoopStep).children, path);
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

  for (const step of pipeline) {
    switch (step.type) {
      case "prompt": {
        if (!step.path.endsWith(".md")) {
          errors.push(`Prompt step "${step.id}": path must end with .md extension: ${step.path}`);
        }

        const resolvedPath = resolvePromptPath(step.path, basePath);
        if (!fs.existsSync(resolvedPath)) {
          errors.push(`Prompt step "${step.id}": prompt file not found: ${resolvedPath}`);
        }

        if (step.append) validateVariableRefs(step.append, step.id, errors, allScopedPaths);
        if (step.prepend) validateVariableRefs(step.prepend, step.id, errors, allScopedPaths);
        if (step.input) validateVariableRefs(step.input, step.id, errors, allScopedPaths);

        if ((step as any).validator) {
          const resolvedValidator = resolveScriptPath((step as any).validator, basePath);
          if (!fs.existsSync(resolvedValidator)) {
            errors.push(`Prompt step "${step.id}": validator script not found: ${resolvedValidator}`);
          } else {
            (step as any).validator = resolvedValidator;
          }
        }

        break;
      }

      case "loop": {
        if ((step as LoopStep).input) {
          validateVariableRefs((step as LoopStep).input!, step.id, errors, allScopedPaths);
        }
        const loopErrors = validateLoop(step as LoopStep, pipeline, basePath, allScopedPaths);
        errors.push(...loopErrors);
        break;
      }

      case "python":
        const pythonStep = step as PythonStep;
        if (!pythonStep.file || !pythonStep.file.trim()) {
          errors.push(`Python step "${step.id}": file cannot be empty`);
        } else {
          const resolvedScript = resolveScriptPath(pythonStep.file, basePath);
          if (!fs.existsSync(resolvedScript)) {
            errors.push(`Python step "${step.id}": script file not found: ${resolvedScript}`);
          } else {
            pythonStep.file = resolvedScript;
          }
        }
        if (pythonStep.args) {
          for (const arg of pythonStep.args) {
            validateVariableRefs(arg, step.id, errors, allScopedPaths);
          }
        }
        if (pythonStep.input) validateVariableRefs(pythonStep.input, step.id, errors, allScopedPaths);
        break;

      case "bash":
        const bashStep = step as BashStep;
        if (bashStep.args) {
          for (const arg of bashStep.args) {
            validateVariableRefs(arg, step.id, errors, allScopedPaths);
          }
        }
        if (bashStep.input) validateVariableRefs(bashStep.input, step.id, errors, allScopedPaths);
        if (!bashStep.command || !bashStep.command.trim()) {
          errors.push(`Bash step "${step.id}": command cannot be empty`);
        } else {
          let cmdRef = bashStep.command;
          if (/\.(sh|py|js|ts)$/.test(cmdRef) || (cmdRef.includes("/") && !cmdRef.startsWith("{"))) {
            const resolvedScript = resolveScriptPath(cmdRef, basePath);
            if (!fs.existsSync(resolvedScript)) {
              errors.push(`Bash step "${step.id}": script file not found: ${resolvedScript}`);
            } else {
              bashStep.command = resolvedScript;
            }
          }
        }
        break;
    }
  }

  return { success: errors.length === 0, errors };
}

function validateLoop(
  loopStep: LoopStep,
  pipeline: PipelineStep[],
  basePath: string,
  allScopedPaths: Set<string>
): string[] {
  const errors: string[] = [];

  if ((loopStep as any).summaryPromptPath) {
    const resolvedSummaryPath = resolvePromptPath((loopStep as any).summaryPromptPath, basePath);
    if (!fs.existsSync(resolvedSummaryPath)) {
      errors.push(`Loop step "${loopStep.id}": summaryPromptPath file not found: ${resolvedSummaryPath}`);
    } else {
      (loopStep as any).summaryPromptPath = resolvedSummaryPath;
    }
  }

  for (const child of loopStep.children) {
    switch (child.type) {
      case "prompt": {
        if (!child.path.endsWith(".md")) {
          errors.push(`Prompt step "${child.id}" in loop "${loopStep.id}": path must end with .md extension: ${child.path}`);
        }

        const resolvedPath = resolvePromptPath(child.path, basePath);
        if (!fs.existsSync(resolvedPath)) {
          errors.push(`Prompt step "${child.id}" in loop "${loopStep.id}": prompt file not found: ${resolvedPath}`);
        }

        if (child.append) validateVariableRefs(child.append, child.id, errors, allScopedPaths);
        if (child.prepend) validateVariableRefs(child.prepend, child.id, errors, allScopedPaths);
        if (child.input) validateVariableRefs(child.input, child.id, errors, allScopedPaths);

        if ((child as any).validator) {
          const resolvedValidator = resolveScriptPath((child as any).validator, basePath);
          if (!fs.existsSync(resolvedValidator)) {
            errors.push(`Prompt step "${child.id}" in loop "${loopStep.id}": validator script not found: ${resolvedValidator}`);
          } else {
            (child as any).validator = resolvedValidator;
          }
        }
        break;
      }

      case "python":
        const pythonChild = child as PythonStep;
        if (!pythonChild.file || !pythonChild.file.trim()) {
          errors.push(`Python step "${child.id}" in loop "${loopStep.id}": file cannot be empty`);
        } else {
          const resolvedScript = resolveScriptPath(pythonChild.file, basePath);
          if (!fs.existsSync(resolvedScript)) {
            errors.push(`Python step "${child.id}" in loop "${loopStep.id}": script file not found: ${resolvedScript}`);
          } else {
            pythonChild.file = resolvedScript;
          }
        }
        if (pythonChild.args) {
          for (const arg of pythonChild.args) {
            validateVariableRefs(arg, child.id, errors, allScopedPaths);
          }
        }
        if (pythonChild.input) validateVariableRefs(pythonChild.input, child.id, errors, allScopedPaths);
        break;

      case "bash":
        const bashChild = child as BashStep;
        if (!bashChild.command || !bashChild.command.trim()) {
          errors.push(`Bash step "${child.id}" in loop "${loopStep.id}": command cannot be empty`);
        } else {
          let cmdRef = bashChild.command;
          if (/\.(sh|py|js|ts)$/.test(cmdRef) || (cmdRef.includes("/") && !cmdRef.startsWith("{"))) {
            const resolvedScript = resolveScriptPath(cmdRef, basePath);
            if (!fs.existsSync(resolvedScript)) {
              errors.push(`Bash step "${child.id}" in loop "${loopStep.id}": script file not found: ${resolvedScript}`);
            } else {
              bashChild.command = resolvedScript;
            }
          }
        }
        if (bashChild.args) {
          for (const arg of bashChild.args) {
            validateVariableRefs(arg, child.id, errors, allScopedPaths);
          }
        }
        if (bashChild.input) validateVariableRefs(bashChild.input, child.id, errors, allScopedPaths);
        break;

      case "loop":
        errors.push(...validateLoop(child as LoopStep, pipeline, basePath, allScopedPaths));
        break;
    }
  }

  return errors;
}

function resolvePromptPath(path: string, basePath: string): string {
  if (path.startsWith("/")) {
    return path;
  }

  const pipelineDir = basePath.split("/").slice(0, -1).join("/");

  // 1. {project-root}/.pi/prompts/<file>.md
  const projectPromptsPath = `${process.cwd()}/.pi/prompts/${path}`;
  if (fs.existsSync(projectPromptsPath)) return projectPromptsPath;

  // 2. ~/.pi/prompts/<file>.md
  const homePromptsPath = `${process.env.HOME || ""}/.pi/prompts/${path}`;
  if (fs.existsSync(homePromptsPath)) return homePromptsPath;

  // 3. {extension-folder}/prompts/<file>.md — fixed static path from extension location
  const extensionPromptsPath = `${EXTENSION_BASE_PATH}/prompts/${path}`;
  if (fs.existsSync(extensionPromptsPath)) return extensionPromptsPath;

  return `${pipelineDir}/${path}`;
}

function resolveScriptPath(path: string, basePath: string): string {
  if (path.startsWith("/")) {
    return path;
  }
  const projectScriptsPath = `${process.cwd()}/.pi/scripts/${path}`;
  if (fs.existsSync(projectScriptsPath)) return projectScriptsPath;

  const homeScriptsPath = `${process.env.HOME || ""}/.pi/agent/scripts/${path}`;
  if (fs.existsSync(homeScriptsPath)) return homeScriptsPath;

  // Fixed static path from extension location
  const extensionScriptsPath = `${EXTENSION_BASE_PATH}/scripts/${path}`;
  if (fs.existsSync(extensionScriptsPath)) return extensionScriptsPath;

  return projectScriptsPath; // Return first for error messaging
}

export function extractVariables(str?: string): Array<{ id: string; type: string }> {
  if (!str) {
    return [];
  }

  const matches = str.match(/\{([^}]+)\}/g);
  if (!matches) {
    return [];
  }

  const variables: Array<{ id: string; type: string }> = [];
  for (const match of matches) {
    const inner = match.slice(1, -1);
    const parts = inner.split(":");

    if (parts.length >= 2) {
      const type = parts[parts.length - 1];
      const id = parts.slice(0, -1).join(":");
      variables.push({ id, type });
    }
  }

  return variables;
}
