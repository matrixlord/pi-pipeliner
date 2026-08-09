import * as fs from "fs";
import * as path from "path";

let logFilePath: string | null = null;

export function initDebugLogger(pipelinePath: string): void {
  if (logFilePath) return;
  
  const pipelineDir = path.dirname(pipelinePath);
  const projectRoot = findProjectRoot(pipelineDir);
  const logsDir = path.join(projectRoot, ".pi", "logs");
  
  try {
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }
    
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    logFilePath = path.join(logsDir, `pipeliner-debug-${timestamp}.log`);
  } catch (err) {
    // Fallback to ~/.pi/agent/pipeliner-debug.log
    const homeLogs = `${process.env.HOME || ""}/.pi/agent`;
    try {
      if (!fs.existsSync(homeLogs)) {
        fs.mkdirSync(homeLogs, { recursive: true });
      }
    } catch (e) {}
    logFilePath = path.join(homeLogs, "pipeliner-debug.log");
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

export function debugLog(message: string): void {
  if (!logFilePath) return;

  const timestamp = new Date().toISOString();
  const output = `[${timestamp}] ${message}\n`;

  try {
    fs.appendFileSync(logFilePath, output);
  } catch (err) {
    // Silently fail — don't break pipeline execution
  }
}

export function debugLogSection(title: string): void {
  const separator = "=".repeat(60);
  debugLog(separator);
  debugLog(`>> ${title}`);
  debugLog(separator);
}
