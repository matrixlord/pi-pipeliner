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

// A key given with --api-key exists only in the running pi: a new session needs a runtime that has it.
export async function runtimeWithCliKey(debugCtx: any): Promise<any> {
  const registry = debugCtx?.modelRegistry;
  const providers = new Set<string>(registry?.getAll?.().map((model: any) => model.provider));
  const withCliKey = [...providers].filter((provider) => registry.getProviderAuthStatus(provider).source === "runtime");
  if (withCliKey.length === 0) return undefined;

  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create();
  for (const provider of withCliKey) {
    const auth = (await registry.getProviderAuth(provider).catch(() => undefined))?.auth;
    // pi returns the key of cloudflare-ai-gateway only in this header.
    const key = auth?.apiKey ?? auth?.headers?.["cf-aig-authorization"]?.replace(/^Bearer /, "");
    if (key) await runtime.setRuntimeApiKey(provider, key);
  }
  return runtime;
}
