import { formatDuration } from "../utils.js";

export class RunningSteps {
  private readonly running = new Map<number, { label: string; startedAt: number }>();
  private nextId = 0;

  start(label: string): () => void {
    const id = this.nextId++;
    this.running.set(id, { label, startedAt: Date.now() });
    return () => { this.running.delete(id); };
  }

  lines(now: number = Date.now()): string[] {
    return [...this.running.values()].map(({ label, startedAt }) => `${label} – ${formatDuration(now - startedAt)}`);
  }
}

export function showSummarizer(debugCtx: any, type: string, path: string): () => void {
  return debugCtx?.runningSteps?.start(`Summarizer (${type}) – ${path}`) ?? (() => {});
}
