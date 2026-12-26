import { spawnSync, type ChildProcess } from "child_process";

export const STOPPED = "Stopped by the user";

const KILL_GRACE_MS = 5000;

const neverStopped = new AbortController().signal;

export function stopSignal(debugCtx: any): AbortSignal {
  return debugCtx?.signal ?? neverStopped;
}

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

interface Row { pid: number; parent: number; command: string }

function listProcesses(): Row[] {
  const { stdout } = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 100_000_000 });
  return [...(stdout ?? "").matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map(([, pid, parent, command]) => ({ pid: +pid, parent: +parent, command }));
}

function treeOf(roots: number[], rows: Row[]): Set<number> {
  const pids = new Set(roots);
  for (const pid of pids) {
    for (const row of rows) if (row.parent === pid) pids.add(row.pid);
  }
  return pids;
}

function killAll(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try { process.kill(pid, signal); } catch {}
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function ended(pids: number[]): Promise<void> {
  while (pids.some(isAlive)) await new Promise((resolve) => setTimeout(resolve, 100));
}

const ending = new WeakMap<AbortSignal, Promise<void>[]>();

export async function stoppedProcessesEnded(signal: AbortSignal): Promise<void> {
  await Promise.all(ending.get(signal) ?? []);
}

// A run that starts after the stop, for example behind an input handler of an extension, is not covered by the first abort()
export function abortOnStop(session: any, signal: AbortSignal): () => void {
  const abort = () => { void session.abort(); };
  signal.addEventListener("abort", abort);
  session.subscribe((event: any) => { if (event.type === "agent_start" && signal.aborted) abort(); });
  return () => signal.removeEventListener("abort", abort);
}

// A process whose command contains `finishes` ends on its own, with the processes it started.
// Then the processes above it get SIGKILL: with SIGTERM they could still end it themselves
export function killOnStop(proc: ChildProcess, signal: AbortSignal, finishes?: string): void {
  const closePipes = () => { for (const pipe of proc.stdio) (pipe as any)?.destroy(); };
  const stop = () => {
    const { pid } = proc;
    if (pid === undefined) return;
    // Only a program that it left running still holds the pipes
    if (proc.exitCode !== null || proc.signalCode !== null) return closePipes();
    const rows = listProcesses();
    const all = treeOf([pid], rows);
    const isFinishing = (row: Row) => finishes !== undefined && row.pid !== pid && all.has(row.pid) && row.command.includes(finishes);
    const servers = rows.filter(isFinishing).map((row) => row.pid);
    const finishing = treeOf(servers, rows);
    const killed = [...all].filter((one) => !finishing.has(one));
    killAll(killed.filter((one) => servers.some((server) => treeOf([one], rows).has(server))), "SIGKILL");
    killAll(killed, "SIGTERM");
    setTimeout(() => {
      killAll([...treeOf(killed, listProcesses())].filter((one) => !finishing.has(one)), "SIGKILL");
      closePipes();
    }, KILL_GRACE_MS).unref();
    ending.set(signal, [...(ending.get(signal) ?? []), ended([...killed, ...servers])]);
  };
  if (signal.aborted) return stop();
  signal.addEventListener("abort", stop, { once: true });
  proc.once("close", () => signal.removeEventListener("abort", stop));
}
