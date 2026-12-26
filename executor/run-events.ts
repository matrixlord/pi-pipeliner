import * as path from "path";
import type { PipelineStep, ExecutionStepResult } from "../pipeline/types.js";
import { logEvent, withSpan, type EventDetails } from "../event-log.js";
import { failureText } from "./failure.js";

const NO_STEP = { step: undefined, step_type: undefined, step_path: undefined, async: undefined, iteration: undefined, summary: undefined };

async function withEndEvent<T>(action: string, name: string, run: () => Promise<T>, describe: (result: T) => EventDetails & { status: string }): Promise<T> {
  const start = performance.now();
  const end = (details: EventDetails & { status: string }) => logEvent(`${name} ${details.status}`, {
    action,
    level: details.outcome === "failure" ? "error" : "info",
    durationMs: performance.now() - start,
    ...details,
  });
  let result: T;
  try {
    result = await run();
  } catch (error) {
    end({ status: "crashed", outcome: "failure", error: error instanceof Error ? error : String(error) });
    throw error;
  }
  end(describe(result));
  return result;
}

export function withPipelineEvents<T extends { failed?: boolean; failReason?: string; stopped?: boolean }>(pipeline: PipelineStep[], userPrompt: string, pipelinePath: string, run: () => Promise<T>): Promise<T> {
  const id = path.basename(String(pipelinePath), ".json");
  return withSpan({ ...NO_STEP, pipeline: id }, () => {
    logEvent(`Pipeline ${id} started`, { action: "pipeline.start", file: pipelinePath, input: userPrompt, steps: pipeline.map(step => `${step.id}:${step.type}`) });
    return withEndEvent("pipeline.end", `Pipeline ${id}`, run, (result) => result.failed
      ? { status: result.stopped ? "stopped" : "failed", outcome: "failure", error: result.failReason }
      : { status: "succeeded", outcome: "success" });
  });
}

export function withStepEvents(step: PipelineStep, parentScope: string, fullPath: string, run: () => Promise<ExecutionStepResult>): Promise<ExecutionStepResult> {
  const fields = {
    step: step.id,
    step_type: step.type,
    step_path: parentScope ? `${parentScope}:${step.id}` : step.id,
    async: (step as any).async === true,
  };
  return withSpan(fields, () => {
    const name = `Step ${fullPath} (${step.type})`;
    logEvent(`${name} started`, { action: "step.start" });
    return withEndEvent("step.end", name, run, describeStep);
  });
}

function describeStep(result: any): EventDetails & { status: string } {
  const output = result.output ?? result.summary;
  if (result.stopped) return { status: "stopped", outcome: "failure", output, error: result.failReason };
  if (result.escaped !== undefined) return { status: "skipped", outcome: "success", output };
  if (result.validatorFailed) return { status: "failed", outcome: "failure", output, error: result.failReason || "output validation failed" };
  if (result.failed || result.modelFailed) return { status: "failed", outcome: "failure", output, error: result.failReason || failureText(result) };
  return { status: "succeeded", outcome: "success", output };
}
