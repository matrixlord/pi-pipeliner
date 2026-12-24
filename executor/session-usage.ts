import type { StepUsage } from "./usage-tracker.js";

function longPrompt(model: any, usage: any): number | undefined {
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  const exceeded = (model?.cost?.tiers ?? []).map((tier: any) => tier.inputTokensAbove).filter((above: number) => promptTokens > above);
  return exceeded.length > 0 ? Math.max(...exceeded) : undefined;
}

export function trackSessionUsage(session: any, stepUsage: StepUsage): void {
  const record = (provider: string, model: string, usage: any) => {
    const cacheWrite1h = usage.cacheWrite1h ?? 0;
    const above = longPrompt(session.model, usage);
    stepUsage.record({
      session: session.sessionId,
      model: `${provider}/${model}`,
      input: usage.input,
      cacheRead: usage.cacheRead,
      cacheWrite5m: usage.cacheWrite - cacheWrite1h,
      cacheWrite1h,
      output: usage.output,
      longPrompt: above,
      cost: usage.cost,
    });
    return above;
  };
  const incomplete = (provider: string, model: string, reason: string) =>
    stepUsage.incomplete(session.sessionId, `${provider}/${model}`, reason);

  let compacting = false;

  session.subscribe((event: any) => {
    if (event.type === "message_end" && event.message?.role === "assistant") {
      const { provider, model, usage, stopReason } = event.message;
      if (usage) record(provider, model, usage);
      if (!usage || stopReason === "error" || stopReason === "aborted") incomplete(provider, model, "request ended without final token counts");
    } else if (event.type === "entry_appended" && event.entry?.type === "usage") {
      record(event.entry.provider, event.entry.model, event.entry.usage);
    } else if (event.type === "compaction_start") {
      compacting = true;
    } else if (event.type === "compaction_end" && compacting) {
      compacting = false;
      const { provider, id } = session.model;
      const usage = event.result?.usage;
      if (!usage) {
        incomplete(provider, id, "compaction without token counts");
      } else if (record(provider, id, usage) !== undefined) {
        incomplete(provider, id, "compaction may combine two shorter prompts");
      }
    } else if (event.type === "summarization_retry_attempt_start") {
      incomplete(session.model.provider, session.model.id, "failed compaction request without token counts");
    }
  });
}
