import { debugLog } from "../debug-logger.js";
import { logEvent } from "../event-log.js";

export interface TokenCounts {
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
}

export interface RequestUsage extends TokenCounts {
  session: string;
  model: string;
  longPrompt?: number;
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total: number };
}

export interface StepUsage {
  record(request: RequestUsage): void;
  incomplete(session: string, model: string, reason: string): void;
}

type Totals = Map<string, TokenCounts & { label: string; reasons: Set<string> }>;

const COUNTS: Array<[keyof TokenCounts, string]> = [
  ["input", "uncached input"],
  ["cacheRead", "cached input"],
  ["cacheWrite5m", "cache write 5m"],
  ["cacheWrite1h", "cache write 1h"],
  ["output", "output"],
];

function entry(totals: Totals, label: string) {
  let found = totals.get(label);
  if (!found) {
    found = { label, input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0, reasons: new Set() };
    totals.set(label, found);
  }
  return found;
}

function line(total: TokenCounts & { label: string; reasons: Set<string> }, extra = ""): string {
  const counts = COUNTS.map(([key, name]) => `${name}=${total[key]}`).join(", ");
  const incomplete = total.reasons.size > 0 ? ` (incomplete: ${[...total.reasons].join("; ")})` : "";
  return `${total.label}: ${counts}${extra}${incomplete}`;
}

function lines(totals: Totals): string[] {
  return [...totals.values()].map((total) => line(total));
}

export class UsageTracker {
  private totals: Totals = new Map();
  private parent?: UsageTracker;
  private onRecord?: (request: RequestUsage) => void;

  constructor(parent?: UsageTracker, onRecord?: (request: RequestUsage) => void) {
    this.parent = parent;
    this.onRecord = onRecord ?? parent?.onRecord;
  }

  child(): UsageTracker {
    return new UsageTracker(this);
  }

  startStep(isDebug: boolean): StepUsage & { finish(): void } {
    const sessions: Totals = new Map();
    const targets = (session: string, model: string) => {
      const scopes = [entry(sessions, `session ${session} ${model}`)];
      for (let tracker: UsageTracker | undefined = this; tracker; tracker = tracker.parent) scopes.push(entry(tracker.totals, model));
      return scopes;
    };
    return {
      record: (request) => {
        const model = request.longPrompt ? `${request.model} [prompts over ${request.longPrompt} tokens]` : request.model;
        for (const total of targets(request.session, model)) {
          for (const [key] of COUNTS) total[key] += request[key];
        }
        const tokens = Object.fromEntries(COUNTS.map(([key]) => [key, request[key]]));
        logEvent(`Model request: ${model}`, { action: "model.usage", session: request.session, model: request.model, tokens, cost_usd: request.cost?.total });
        this.onRecord?.(request);
      },
      incomplete: (session, model, reason) => {
        for (const total of targets(session, model)) total.reasons.add(reason);
      },
      finish: () => {
        if (isDebug) for (const line of lines(sessions)) debugLog(`  [usage] ${line}`);
        sessions.clear();
      },
    };
  }

  grandTotal(): string {
    const sum = entry(new Map(), "Token usage grand total");
    for (const total of this.totals.values()) {
      for (const [key] of COUNTS) sum[key] += total[key];
      for (const reason of total.reasons) sum.reasons.add(reason);
    }
    return line(sum, `, total=${COUNTS.reduce((n, [key]) => n + sum[key], 0)}`);
  }

  report(): string {
    if (this.totals.size === 0) return "";
    return ["Token usage per model:", ...lines(this.totals).sort().map((line) => `  ${line}`)].join("\n");
  }
}
