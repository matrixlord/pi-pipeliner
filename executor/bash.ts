import { resolveVariablesInString } from "./prompt.js";
import { spawn, type SpawnOptions } from "child_process";
import { debugLog } from "../debug-logger.js";

export async function executeBash(
  command: string,
  args?: string[],
  debugCtx?: any
): Promise<{ output: string; exitCode: number; _timedOut?: boolean }> {
  const isDebug = !!(debugCtx?.isDebug);

  const resolvedCommand = resolveVariablesInString(command, debugCtx?.variables || {});

  if (isDebug) {
    debugLog(`Executing Bash command (resolved): ${resolvedCommand}`);
    debugLog(`Original command: ${command}`);
    debugLog(`Args: ${(args || []).join(" ")}`);
  }

  const resolvedArgs: string[] = [];

  if (args && args.length > 0) {
    for (const arg of args) {
      let resolvedArg = resolveVariablesInString(arg, debugCtx?.variables || {});
      if (/^(.+\/)?(.+)\.(sh|py|js|ts)$/.test(resolvedArg) || (resolvedArg.includes("/") && !resolvedArg.startsWith("{"))) {
        try {
          const path = await import("path");
          resolvedArgs.push(path.resolve(process.cwd(), resolvedArg));
        } catch (e) {}
      } else {
        resolvedArgs.push(resolvedArg);
      }
    }
  }

  if (isDebug) {
    const fullResolvedCmd = `${resolvedCommand}${resolvedArgs.length > 0 ? " " + resolvedArgs.join(" ") : ""}`;
    debugLog(`Full command: ${fullResolvedCmd}`);
  }

  const spawnOpts: SpawnOptions = {
    cwd: process.cwd(),
    encoding: "utf8" as any,
    shell: true,
  };

  const timeoutMs = (debugCtx?.timeout ?? 120) * 1000 || 120000;

  return new Promise((resolve) => {
    let output = "";
    let stderrOutput = "";

    const fullCommand = `${resolvedCommand}${resolvedArgs.length > 0 ? " " + resolvedArgs.join(" ") : ""}`;

    const proc = spawn(fullCommand, [], spawnOpts);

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
      if (isDebug) debugLog(`Bash process timed out after ${timeoutMs / 1000}s`);
      try { proc.kill(); } catch(e) {}
      resolve({ output: `${output}${stderrOutput}`, exitCode: -1, _timedOut: true });
    }, timeoutMs);

    proc.on("close", (code) => {
      if (!timedOut) {
        clearTimeout(timer);
        const fullOutput = `${output}${stderrOutput}`;
        if (isDebug) debugLog(`Bash process exited with code: ${code ?? 0}`);
        resolve({
          output: fullOutput.trim(),
          exitCode: code ?? 0,
        });
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      if (isDebug) debugLog(`Bash process error: ${err.message}`);
      resolve({ output: err.message, exitCode: 1 });
    });
  });
}
