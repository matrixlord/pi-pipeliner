export type ModelResolution = { model: any; error?: undefined } | { model?: undefined; error: string };

export function resolveModel(spec: string | undefined, debugCtx: any): ModelResolution {
  if (!spec) return { model: debugCtx?.model };
  const slash = spec.indexOf("/");
  const provider = spec.slice(0, slash);
  const modelId = spec.slice(slash + 1);
  const registry = debugCtx?.modelRegistry;
  const resolved = registry?.find(provider, modelId);
  if (!resolved) return { error: `"${spec}" not found in model catalog` };
  if (registry.hasConfiguredAuth && !registry.hasConfiguredAuth(resolved)) {
    return { error: `no credentials configured for "${spec}"` };
  }
  return { model: resolved };
}
