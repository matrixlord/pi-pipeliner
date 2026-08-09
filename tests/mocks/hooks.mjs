import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const mockUrl = new URL("./pi-coding-agent-mock.mjs", import.meta.url).href;
// This file lives at <package-root>/tests/mocks/hooks.mjs — walk up two levels
// to get the package root, rather than string-matching a folder name (which
// breaks if the checkout/package directory isn't literally named "pipeliner").
const PACKAGE_ROOT = new URL("../../", import.meta.url).href;

export function resolve(specifier, context, nextResolve) {
  if (specifier === "@earendil-works/pi-coding-agent") {
    return { shortCircuit: true, url: mockUrl };
  }

  // Rewrite .js imports to .ts for local source files (strip-types mode)
  if (specifier.endsWith(".js") && context.parentURL?.startsWith(PACKAGE_ROOT)) {
    const tsUrl = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL).href;
    const tsPath = fileURLToPath(tsUrl);
    if (existsSync(tsPath)) {
      return { shortCircuit: true, url: tsUrl };
    }
  }

  return nextResolve(specifier, context);
}
