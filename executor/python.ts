import { resolveVariablesInString } from "./prompt.js";
import { spawn, type SpawnOptions } from "child_process";
import { debugLog } from "../debug-logger.js";

export async function executePython(
  command: string,
  file?: string,
  args?: string[],
  debugCtx?: any
): Promise<{ output: string; exitCode: number; _timedOut?: boolean }> {
  const isDebug = !!(debugCtx?.isDebug);

  const resolvedFile = file ? resolveVariablesInString(file, debugCtx?.variables || {}) : undefined;

  if (isDebug) {
    debugLog(`Executing Python command: ${command}`);
    debugLog(`Resolved file: ${resolvedFile || "(none)"}`);
    debugLog(`Original file: ${file || "(none)"}`);
    debugLog(`Args: ${(args || []).join(" ")}`);
  }

  const resolvedArgs: string[] = [];

  if (resolvedFile) {
    resolvedArgs.push(resolvedFile);
  }

  if (args && args.length > 0) {
    for (const arg of args) {
      const vars = debugCtx?.variables || {};
      let resolvedArg = vars ? resolveVariablesInString(arg, vars) : arg;
      resolvedArgs.push(resolvedArg);
    }
  }

  const spawnOpts: SpawnOptions = {
    cwd: process.cwd(),
    encoding: "utf8" as any,
  };

  const timeoutMs = (debugCtx?.timeout ?? 120) * 1000 || 120000;

  return new Promise((resolve) => {
    let output = "";
    let stderrOutput = "";

    const proc = spawn(command, resolvedArgs, spawnOpts);

    proc.stdout.on("data", (data: Buffer | string) => {
      if (isDebug) debugLog(`[stdout] ${String(data).trim()}`);
      output += String(data);
    });

    proc.stderr.on("data", (data: Buffer | string) => {
      if (isDebug) debugLog(`[stderr] ${String(data).trim()}`);
      stderrOutput += String(data);
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (isDebug) debugLog(`Python process timed out after ${timeoutMs / 1000}s`);
      try { proc.kill(); } catch(e) {}
      resolve({ output: `${output}${stderrOutput}`, exitCode: -1, _timedOut: true });
    }, timeoutMs);

    proc.on("close", (code) => {
      if (!timedOut) {
        clearTimeout(timer);
        const fullOutput = `${output}${stderrOutput}`;
        if (isDebug) debugLog(`Python process exited with code: ${code ?? 0}`);
        resolve({
          output: fullOutput.trim(),
          exitCode: code ?? 0,
        });
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      if (isDebug) debugLog(`Python process error: ${err.message}`);
      resolve({ output: err.message, exitCode: 1 });
    });
  });
}
