import type { SummaryConfig, SummarizeContext, SummarySession, SummaryValidateContext } from "../registry.js";
import { resolveModel, runtimeWithCliKey } from "./model.js";
import { abortOnStop, stopSignal } from "../stop.js";
import { trackSessionUsage } from "../session-usage.js";
import { debugLog } from "../../debug-logger.js";
import { logModelMessage } from "../model-events.js";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function validatePromptSummaryConfig(config: SummaryConfig, ctx: SummaryValidateContext): string | null {
  const p = `Loop step "${ctx.loopId}": summary`;
  if ("model" in config) {
    const model = config.model;
    const slash = typeof model === "string" ? model.indexOf("/") : -1;
    if (slash <= 0 || slash === model.length - 1) {
      return `${p}.model must be in "provider/model-id" form, got ${JSON.stringify(model)}`;
    }
  }
  if ("effort" in config && !THINKING_LEVELS.includes(config.effort)) {
    return `${p}.effort must be one of ${THINKING_LEVELS.join(", ")}`;
  }
  return null;
}

export async function summarizeWithPrompt(prompt: string, config: SummaryConfig, ctx: SummarizeContext): Promise<SummarySession> {
  const resolution = resolveModel(config.model, ctx.debugCtx);
  if (resolution.error) throw new Error(resolution.error);

  const { createAgentSession, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { session } = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    model: resolution.model,
    modelRuntime: await runtimeWithCliKey(ctx.debugCtx),
    cwd: process.cwd(),
    tools: [],
    ...(config.effort ? { thinkingLevel: config.effort } : {}),
  });

  trackSessionUsage(session, ctx.usage);
  session.settingsManager.applyOverrides({ retry: { enabled: false } });

  let text = "";
  let lastStopReason: string | undefined;
  session.subscribe((event: any) => {
    if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
      text += event.assistantMessageEvent.delta;
    } else if (event.type === "message_end" && event.message?.role === "assistant") {
      lastStopReason = event.message.stopReason;
      if (lastStopReason === "error") text = "";
      if (ctx.isDebug) logModelMessage(event.message);
      if (ctx.isDebug && event.message.errorMessage) {
        debugLog(`Summary model error for loop "${ctx.loopId}" iteration ${ctx.iteration}: ${event.message.errorMessage}`);
      }
    } else if (event.type === "compaction_end" && event.willRetry) {
      text = "";
    }
  });

  const signal = stopSignal(ctx);
  const release = abortOnStop(session, signal);
  const dispose = () => {
    release();
    session.dispose();
  };

  const send = async (message: string): Promise<string> => {
    signal.throwIfAborted();
    text = "";
    await session.prompt(message, { expandPromptTemplates: false });
    signal.throwIfAborted();
    return text.trim();
  };

  try {
    const output = await send(`tool: No tools allowed\n\n${prompt.trim()}`);
    return { output, reply: send, dispose, get cutOff() { return lastStopReason === "length"; } };
  } catch (err) {
    dispose();
    throw err;
  }
}
