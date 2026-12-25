import * as fs from "fs";
import * as path from "path";
import { AsyncLocalStorage } from "node:async_hooks";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { logEvent, withEventFile, type EventDetails } from "./event-log.js";

let logFilePath: string | null = null;

export function initDebugLogger(pipelinePath: string): void {
  if (logFilePath) return;
  
  const pipelineDir = path.dirname(pipelinePath);
  const projectRoot = findProjectRoot(pipelineDir);
  const logsDir = path.join(projectRoot, CONFIG_DIR_NAME, "logs");
  
  try {
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }
    
    for (let time = Date.now(); !logFilePath || fs.existsSync(logFilePath); time++) {
      const timestamp = new Date(time).toISOString().replace(/[:.]/g, "-");
      logFilePath = path.join(logsDir, `pipeliner-debug-${timestamp}-${path.basename(pipelinePath, ".json")}.log`);
    }
    fs.appendFileSync(logFilePath, "");
  } catch (err) {
    // Fallback to pipeliner-debug.log in pi's agent folder
    const homeLogs = getAgentDir();
    logFilePath = path.join(homeLogs, "pipeliner-debug.log");
    try {
      if (!fs.existsSync(homeLogs)) {
        fs.mkdirSync(homeLogs, { recursive: true });
      }
      fs.appendFileSync(logFilePath, "");
    } catch (e) {
      logFilePath = null;
    }
  }
}

export function getLogPath(): string | null {
  return logFilePath;
}

export function resetDebugLogger(): void {
  logFilePath = null;
}

function findProjectRoot(dir: string): string {
  let current = dir;
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

const logFileOverride = new AsyncLocalStorage<string>();

function currentLogPath(): string | null {
  return logFileOverride.getStore() ?? logFilePath;
}

export async function withDebugLogFile<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  } catch (err) {
    // Silently fail: don't break pipeline execution
  }
  const eventPath = `${filePath.replace(/\.log$/, "")}.jsonl`;
  return logFileOverride.run(filePath, () => debugBuffer.run(undefined, () => withEventFile(eventPath, fn)));
}

export function debugLog(message: string, details?: EventDetails): void {
  logEvent(message, details);
  writeDebugLine(message);
}

function writeDebugLine(message: string): void {
  if (!currentLogPath()) return;

  const timestamp = new Date().toISOString();
  writeDebugText(`[${timestamp}] ${message}\n`);
}

function writeDebugText(text: string): void {
  const buffer = debugBuffer.getStore();
  if (buffer) {
    buffer.push(text);
    return;
  }
  const filePath = currentLogPath();
  if (!filePath) return;
  try {
    fs.appendFileSync(filePath, text);
  } catch (err) {
    // Silently fail: don't break pipeline execution
  }
}

const debugBuffer = new AsyncLocalStorage<string[] | undefined>();

export async function withBufferedDebugLog<T>(fn: () => Promise<T>): Promise<T> {
  const buffer: string[] = [];
  try {
    return await debugBuffer.run(buffer, fn);
  } finally {
    if (buffer.length > 0) writeDebugText(buffer.join(""));
  }
}

export function debugLogSection(title: string): void {
  const separator = "=".repeat(60);
  logEvent(title);
  writeDebugLine(separator);
  writeDebugLine(`>> ${title}`);
  writeDebugLine(separator);
}
