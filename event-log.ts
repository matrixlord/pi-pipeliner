import * as fs from "fs";
import { randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

export interface EventDetails {
  action?: string;
  level?: "debug" | "info" | "warn" | "error";
  outcome?: "success" | "failure" | "unknown";
  durationMs?: number;
  error?: string | Error;
  [field: string]: unknown;
}

type Fields = Record<string, unknown>;
interface EventFile { path: string; traceId: string; seq: number }
interface Span { file: EventFile; id: string; parentId?: string; fields: Fields }

const currentSpan = new AsyncLocalStorage<Span | undefined>();
const newId = (bytes: number) => randomBytes(bytes).toString("hex");

export function withEventFile<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  if (currentSpan.getStore()) return fn();
  return currentSpan.run({ file: { path: filePath, traceId: newId(16), seq: 0 }, id: newId(8), fields: {} }, fn);
}

export function withSpan<T>(fields: Fields, fn: () => Promise<T>): Promise<T> {
  const parent = currentSpan.getStore();
  if (!parent) return fn();
  return currentSpan.run({ file: parent.file, id: newId(8), parentId: parent.id, fields: { ...parent.fields, ...fields } }, fn);
}

export function withEventFields<T>(fields: Fields, fn: () => Promise<T>): Promise<T> {
  const span = currentSpan.getStore();
  return span ? currentSpan.run({ ...span, fields: { ...span.fields, ...fields } }, fn) : fn();
}

export function setEventFields(fields: Fields): void {
  const span = currentSpan.getStore();
  if (span) Object.assign(span.fields, fields);
}

function levelOf(message: string): EventDetails["level"] {
  const tag = /^\s*\[(ERROR|WARN)\]/.exec(message)?.[1];
  return tag === "ERROR" ? "error" : tag === "WARN" ? "warn" : "info";
}

export function logEvent(message: string, details?: EventDetails): void {
  const span = currentSpan.getStore();
  if (!span) return;
  try {
    const { action = "log", level = levelOf(message), outcome, durationMs, error, ...own } = details ?? {};
    fs.appendFileSync(span.file.path, JSON.stringify({
      "@timestamp": new Date().toISOString(),
      "log.level": level,
      message: String(message).trim(),
      "event.action": action,
      "event.outcome": outcome,
      "event.duration": durationMs === undefined ? undefined : Math.round(durationMs * 1e6),
      "error.message": error instanceof Error ? error.message : error,
      "trace.id": span.file.traceId,
      "span.id": span.id,
      pipeliner: { ...own, ...span.fields, parent_span: span.parentId, seq: ++span.file.seq },
    }) + "\n");
  } catch (err) {
    // Silently fail: don't break pipeline execution
  }
}
