import type { PipelineStep } from "../pipeline/types.js";
import { debugLog, withBufferedDebugLog } from "../debug-logger.js";
import { extractVariables } from "../pipeline/helpers.js";
import { getExecutor } from "./registry.js";

export class AsyncSteps {
  private readonly running = new Map<string, Promise<void>>();
  private readonly scope: string;
  private readonly isDebug: boolean;
  private readonly noun: { one: string; many: string };

  constructor(scope: string, isDebug: boolean, noun: { one: string; many: string }) {
    this.scope = scope;
    this.isDebug = isDebug;
    this.noun = noun;
  }

  async waitBefore(step: PipelineStep): Promise<void> {
    const runningIds = [...this.running.keys()];
    const waitsForAll = getExecutor(step.type)?.waitsForAsync === true;
    const awaited = waitsForAll ? runningIds : referencedIds(step, this.scope, runningIds);
    if (awaited.length === 0) return;
    if (this.isDebug) {
      const reason = waitsForAll ? "" : " it references";
      debugLog(`  ${this.noun.one} "${step.id}" waits for running async ${this.noun.many}${reason}: ${awaited.join(", ")}`);
    }
    await Promise.all(awaited.map(id => this.running.get(id)));
  }

  async waitFor(ids: string[]): Promise<void> {
    const awaited = ids.filter(id => this.running.has(id));
    if (awaited.length === 0) return;
    if (this.isDebug) {
      debugLog(`  Waiting for running async ${this.noun.many} that run first: ${awaited.join(", ")}`);
    }
    await Promise.all(awaited.map(id => this.running.get(id)));
  }

  start(id: string, run: () => Promise<void>, onError: (error: unknown) => void): void {
    if (this.isDebug) {
      debugLog(`  ${this.noun.one} "${id}" started async — its debug output is written when it finishes`);
    }
    this.running.set(id, withBufferedDebugLog(run).catch(onError).finally(() => { this.running.delete(id); }));
  }

  async waitAll(): Promise<void> {
    if (this.running.size === 0) return;
    if (this.isDebug) {
      debugLog(`  Waiting for ${this.running.size} running async ${this.noun.many} to finish: ${[...this.running.keys()].join(", ")}`);
    }
    await Promise.all(this.running.values());
  }
}

function referencedIds(step: PipelineStep, scope: string, runningIds: string[]): string[] {
  const strings: string[] = [];
  collectStrings(step, strings);
  const refs = strings.flatMap(s => extractVariables(s).map(v => v.id));
  return runningIds.filter(id => {
    const scoped = scope ? `${scope}:${id}` : id;
    return refs.some(ref => ref === scoped || ref.startsWith(`${scoped}:`));
  });
}

function collectStrings(value: unknown, strings: string[]): void {
  if (typeof value === "string") {
    strings.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, strings);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, strings);
  }
}
