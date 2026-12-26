export interface PipelineRun {
  name: string;
  stop: AbortController;
  ended: AbortController;
}

const KEY = Symbol.for("pipeliner.runs");
const shared = globalThis as any;

// Shared by all instances of this extension: /reload loads a new one while the old one still runs its pipelines
export const pipelineRuns: Set<PipelineRun> = (shared[KEY] ??= new Set<PipelineRun>());

export function startRun(name: string): PipelineRun {
  const run = { name, stop: new AbortController(), ended: new AbortController() };
  pipelineRuns.add(run);
  return run;
}

export function endRun(run: PipelineRun): void {
  pipelineRuns.delete(run);
  run.ended.abort();
}
