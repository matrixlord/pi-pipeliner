import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { pipelineRuns } from "./executor/pipeline-runs.js";

const STOP = "Stop";
const KEEP_RUNNING = "Keep running";
const KEY_RELEASE = /^\x1b\[[\d;:]*:3[u~A-Z]$/;

const stoppable = () => [...pipelineRuns].filter((run) => !run.stop.signal.aborted);

function findTui(ctx: ExtensionContext): any {
  let tui: any;
  const key = "pipeliner-find-tui";
  ctx.ui.setWidget(key, (found: any) => {
    tui = found;
    return { render: () => [], invalidate() {} };
  });
  ctx.ui.setWidget(key, undefined);
  return tui;
}

// Dialogs, menus and suggestions keep their own Esc
function isPromptBoxEsc(tui: any, data: string): boolean {
  const focused = tui?.getFocusedComponent?.();
  if (KEY_RELEASE.test(data) || typeof focused?.isShowingAutocomplete !== "function") return false;
  return focused.keybindings?.matches(data, "app.interrupt") === true && !focused.isShowingAutocomplete();
}

function findRunningBash(component: any): any {
  if (component?.status === "running" && typeof component.setComplete === "function") return component;
  for (const child of component?.children ?? []) {
    const found = findRunningBash(child);
    if (found) return found;
  }
  return undefined;
}

// The last running ! command. pi can take it off the screen while it runs, for example with /reload, which also loads a new instance of this extension
const shared: { command?: any } = ((globalThis as any)[Symbol.for("pipeliner.bash")] ??= {});

function isBashRunning(tui: any): boolean {
  shared.command = findRunningBash(tui) ?? shared.command;
  return shared.command?.status === "running";
}

async function ask(ctx: ExtensionContext): Promise<void> {
  for (const run of stoppable()) {
    if (run.ended.signal.aborted) continue;
    const answer = await ctx.ui.select(`Stop pipeline "${run.name}"?`, [STOP, KEEP_RUNNING], { signal: run.ended.signal });
    if (answer === STOP) run.stop.abort();
    if (answer !== KEEP_RUNNING) return;
  }
}

export function askOnEsc(pi: ExtensionAPI): void {
  pi.on("session_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    if (event.reason !== "reload") shared.command = undefined;
    const tui = findTui(ctx);
    let isAsking = false;

    ctx.ui.onTerminalInput((data) => {
      // On every key, so that the command is known before pi takes it off the screen
      const bashRunning = isBashRunning(tui);
      if (isAsking || stoppable().length === 0) return undefined;
      if (!isPromptBoxEsc(tui, data) || bashRunning || !ctx.isIdle()) return undefined;
      if (ctx.ui.getEditorText().trimStart().startsWith("!")) return undefined;
      isAsking = true;
      void ask(ctx).finally(() => { isAsking = false; });
      return { consume: true };
    });
  });
}
