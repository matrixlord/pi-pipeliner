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

// A key given with --api-key exists only in the running pi. Read it before the run: /new, /resume and /fork retire the registry.
export async function readCliKeys(registry: any): Promise<Map<string, string>> {
  const providers = new Set<string>(registry?.getAll?.().map((model: any) => model.provider));
  const keys = new Map<string, string>();
  for (const provider of providers) {
    if (registry.getProviderAuthStatus(provider).source !== "runtime") continue;
    const auth = (await registry.getProviderAuth(provider).catch(() => undefined))?.auth;
    // pi returns the key of cloudflare-ai-gateway only in this header.
    const key = auth?.apiKey ?? auth?.headers?.["cf-aig-authorization"]?.replace(/^Bearer /, "");
    if (key) keys.set(provider, key);
  }
  return keys;
}

// A new session needs a runtime that has the keys given with --api-key.
export async function runtimeWithCliKey(debugCtx: any): Promise<any> {
  const keys: Map<string, string> | undefined = debugCtx?.cliKeys;
  if (!keys?.size) return undefined;
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create();
  for (const [provider, key] of keys) await runtime.setRuntimeApiKey(provider, key);
  return runtime;
}
