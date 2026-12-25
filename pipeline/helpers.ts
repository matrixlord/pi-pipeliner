import * as fs from "fs";
import * as os from "os";
import { dirname, isAbsolute } from "path";
import { fileURLToPath } from "url";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";

const EXTENSION_BASE_PATH = dirname(dirname(fileURLToPath(import.meta.url)));

const BUILTIN_VARIABLES = new Set(["user:prompt", "project:path", "agents_md:prompt", "new:line"]);

export function validateVariableRefs(
  str: string | string[],
  stepId: string,
  errors: string[],
  allScopedPaths: Set<string>
): void {
  const items = Array.isArray(str) ? str : [str];
  for (const item of items) {
    const vars = extractVariables(item);
    for (const varRef of vars) {
      const isStepOutput = varRef.type === "output" && allScopedPaths.has(varRef.id);
      if (!isStepOutput && !BUILTIN_VARIABLES.has(`${varRef.id}:${varRef.type}`)) {
        errors.push(`Unknown variable reference {${varRef.id}:${varRef.type}} in step "${stepId}"`);
      }
    }
  }
}

export function validateSkills(value: unknown, stepId: string, loopId?: string, stepLabel: string = "Prompt step"): string | null {
  const prefix = loopId
    ? `${stepLabel} "${stepId}" in loop "${loopId}"`
    : `${stepLabel} "${stepId}"`;
  if (!Array.isArray(value)) return `${prefix}: skills must be an array of strings`;
  for (const pattern of value) {
    if (typeof pattern !== "string" || !pattern.trim()) return `${prefix}: each entry in skills must be a non-empty string`;
    try {
      new RegExp(pattern);
    } catch (err) {
      return `${prefix}: skills: ${(err as Error).message}`;
    }
  }
  return null;
}

export function validateAppendOrPrepend(
  value: string | string[],
  stepId: string,
  field: string,
  loopId?: string,
  stepLabel: string = "Prompt step"
): string | null {
  const prefix = loopId
    ? `${stepLabel} "${stepId}" in loop "${loopId}"`
    : `${stepLabel} "${stepId}"`;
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

export function validateModelField(value: unknown, stepId: string, loopId?: string): string | null {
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


export function resolvePromptPath(path: string, basePath: string): string {
  if (isAbsolute(path)) {
    return path;
  }

  const pipelineDir = basePath.split("/").slice(0, -1).join("/");

  // 1. {project-root}/.pi/prompts/<file>.md
  const projectPromptsPath = `${process.cwd()}/${CONFIG_DIR_NAME}/prompts/${path}`;
  if (fs.existsSync(projectPromptsPath)) return projectPromptsPath;

  // 2. ~/.pi/prompts/<file>.md
  const homePromptsPath = `${os.homedir()}/${CONFIG_DIR_NAME}/prompts/${path}`;
  if (fs.existsSync(homePromptsPath)) return homePromptsPath;

  // 3. {extension-folder}/prompts/<file>.md: fixed static path from extension location
  const extensionPromptsPath = `${EXTENSION_BASE_PATH}/prompts/${path}`;
  if (fs.existsSync(extensionPromptsPath)) return extensionPromptsPath;

  return `${pipelineDir}/${path}`;
}

export function resolveScriptPath(path: string, basePath: string): string {
  if (isAbsolute(path)) {
    return path;
  }
  const projectScriptsPath = `${process.cwd()}/${CONFIG_DIR_NAME}/scripts/${path}`;
  if (fs.existsSync(projectScriptsPath)) return projectScriptsPath;

  const homeScriptsPath = `${os.homedir()}/${CONFIG_DIR_NAME}/scripts/${path}`;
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
