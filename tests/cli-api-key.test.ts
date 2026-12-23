// Verifies that the session of a prompt step and of a loop summary gets the key
// given to pi with --api-key, and no model runtime of its own without one:
// imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import { executeStep } from "../executor/executor.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");

const models = [
  { id: "m1", provider: "groq" },
  { id: "m2", provider: "groq" },
  { id: "m3", provider: "custom" },
  { id: "m4", provider: "cloudflare-ai-gateway" },
  { id: "m5", provider: "broken" },
];

async function auth(provider: string): Promise<any> {
  if (provider === "broken") throw new Error("auth failed");
  if (provider === "cloudflare-ai-gateway") {
    return { auth: { headers: { "cf-aig-authorization": `Bearer ${provider}-key`, Authorization: null } } };
  }
  return { auth: { apiKey: `${provider}-key` } };
}

async function runtimeOf(step: any, replies: string[], sources: Record<string, string>) {
  const mock: any = { replies };
  (globalThis as any).__piMock = mock;
  const debugCtx = {
    isDebug: false,
    model: models[0],
    modelRegistry: {
      find: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
      hasConfiguredAuth: () => true,
      getAll: () => models,
      getProviderAuthStatus: (provider: string) => ({ configured: true, source: sources[provider] }),
      getProviderAuth: auth,
    },
  };
  await executeStep(step, "/tmp", {}, debugCtx);
  return mock.options.modelRuntime;
}

const prompt = { id: "p", type: "prompt", path: "hello.md" };
const loop = { id: "l", type: "loop", max: 1, outputEscapeCondition: { p: "DONE" }, summary: {}, children: [prompt] };
const cli = { groq: "runtime", custom: "models_json_key" };
const gateway = { "cloudflare-ai-gateway": "runtime", custom: "models_json_key" };
const broken = { broken: "runtime" };
const files = { groq: "stored", custom: "models_json_key" };

for (const [name, step, replies] of [["prompt step", prompt, ["DONE"]], ["loop summary", loop, ["DONE", "the summary"]]] as const) {
  console.log(name);
  const withKey = await runtimeOf(step, [...replies], cli);
  assert(JSON.stringify(withKey?.keys) === '{"groq":"groq-key"}', `only the command line key is passed on (${JSON.stringify(withKey?.keys)})`);
  const withGateway = await runtimeOf(step, [...replies], gateway);
  assert(JSON.stringify(withGateway?.keys) === '{"cloudflare-ai-gateway":"cloudflare-ai-gateway-key"}', `a key that pi returns in a header is passed on (${JSON.stringify(withGateway?.keys)})`);
  const withBroken = await runtimeOf(step, [...replies], broken);
  assert(JSON.stringify(withBroken?.keys) === "{}", "a provider whose auth fails does not stop the step");
  const without = await runtimeOf(step, [...replies], files);
  assert(without === undefined, "without --api-key pi creates the runtime as before");
}

delete (globalThis as any).__piMock;

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
