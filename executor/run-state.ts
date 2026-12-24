import * as fs from "fs";
import * as path from "path";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import type { PipelineStep, VariableValue } from "../pipeline/types.js";

function statePath(pipelinePath: string): string {
  return path.join(process.cwd(), CONFIG_DIR_NAME, "state", `${path.basename(pipelinePath, ".json")}.json`);
}

function keptKeys(steps: PipelineStep[], scope: string = ""): string[] {
  return steps.flatMap((step: any) => [
    ...(step.persistOnFailure === true ? [`${scope}${step.id}:output`] : []),
    ...(step.type === "loop" ? keptKeys(step.children, `${scope}${step.id}:`) : []),
  ]);
}

export function loadRunState(pipelinePath: string, userPrompt: string): VariableValue {
  try {
    const saved = JSON.parse(fs.readFileSync(statePath(pipelinePath), "utf8"));
    return saved.userPrompt === userPrompt ? saved.variables : {};
  } catch {
    return {};
  }
}

export function saveRunState(pipeline: PipelineStep[], pipelinePath: string, userPrompt: string, variables: VariableValue): void {
  const kept = Object.fromEntries(keptKeys(pipeline).filter(key => variables[key]).map(key => [key, variables[key]]));
  if (Object.keys(kept).length === 0) {
    if (Object.keys(loadRunState(pipelinePath, userPrompt)).length > 0) clearRunState(pipelinePath);
    return;
  }
  const file = statePath(pipelinePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ userPrompt, variables: kept }));
}

export function clearRunState(pipelinePath: string): void {
  fs.rmSync(statePath(pipelinePath), { force: true });
}
