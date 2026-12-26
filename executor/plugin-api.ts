import { assemblePrompt, findPromptFile, hideOtherSkills, injectToolsContext, resolveInput, resolveVariablesDetailed, resolveVariablesInString, runValidatorScript } from "./prompt.js";
import { extractVariables } from "../pipeline/helpers.js";
import { debugLog, debugLogSection, withDebugLogFile } from "../debug-logger.js";
import { logEvent } from "../event-log.js";
import { killOnStop, pause } from "./stop.js";
import { executePipeline } from "./executor.js";
import { DefaultResourceLoader, formatSkillsForPrompt, getAgentDir } from "@earendil-works/pi-coding-agent";

function checkInputEscape(step: any, variables: Record<string, string>): any | null {
  if (!step.input || !step.inputEscapeCondition) return null;
  const resolved = resolveInput(step.input, variables);
  if (!resolved.includes(step.inputEscapeCondition)) return null;
  return {
    stepId: step.id,
    output: "",
    escaped: true,
    inputResolutions: [{ original: step.input, resolved }],
    timestamp: Date.now(),
  };
}

async function skillsPrompt(cwd: string, patterns?: string[]): Promise<string> {
  const loader = new DefaultResourceLoader({ cwd, agentDir: getAgentDir() });
  await loader.reload();
  return formatSkillsForPrompt(hideOtherSkills(loader.getSkills().skills, patterns)).trim();
}

const helpers = {
  resolveVariables: resolveVariablesInString,
  resolveVariablesDetailed,
  resolveInput,
  extractVariables,
  assemblePrompt,
  findPromptFile,
  injectToolsContext,
  runValidatorScript,
  checkInputEscape,
  skillsPrompt,
  debugLog,
  debugLogSection,
  logEvent,
  executePipeline,
  withDebugLogFile,
  killOnStop,
  pause,
};

export function buildPluginHelpers(): Record<string, any> {
  return helpers;
}
