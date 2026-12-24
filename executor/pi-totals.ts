import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { RequestUsage } from "./usage-tracker.js";

export function addToPiTotals(pi: ExtensionAPI, request: RequestUsage): void {
  const { input, output, cacheRead, cacheWrite5m, cacheWrite1h } = request;
  const cacheWrite = cacheWrite5m + cacheWrite1h;
  try {
    const slash = request.model.indexOf("/");
    pi.appendUsage({
      kind: "pipeliner",
      provider: slash === -1 ? "pipeliner" : request.model.slice(0, slash),
      model: request.model.slice(slash + 1),
      usage: {
        input,
        output,
        cacheRead,
        cacheWrite,
        cacheWrite1h,
        totalTokens: input + output + cacheRead + cacheWrite,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, ...request.cost },
      },
    });
  } catch {
    // The pipeline goes on after /new, /resume, /fork and /reload, but pi then refuses this call. pi before 1.8.0 does not have it.
  }
}
