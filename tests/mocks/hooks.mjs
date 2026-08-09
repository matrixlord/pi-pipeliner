import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const mockUrl = new URL("./pi-coding-agent-mock.mjs", import.meta.url).href;

export function resolve(specifier, context, nextResolve) {
  if (specifier === "@earendil-works/pi-coding-agent") {
    return { shortCircuit: true, url: mockUrl };
  }

  // Rewrite .js imports to .ts for local source files (strip-types mode)
  if (specifier.endsWith(".js") && context.parentURL?.includes("/pipeliner/")) {
    const tsUrl = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL).href;
    const tsPath = fileURLToPath(tsUrl);
    if (existsSync(tsPath)) {
      return { shortCircuit: true, url: tsUrl };
    }
  }

  return nextResolve(specifier, context);
}
