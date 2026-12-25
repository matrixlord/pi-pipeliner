import { homedir } from "node:os";
import { join } from "node:path";

// Minimal mock of @earendil-works/pi-coding-agent for tests that import loop.ts/executor.ts directly.
//
// prompt.ts's idle-detection state machine only resolves once it observes an
// agent_start followed by an agent_settled event from session.subscribe(). This mock
// simulates a turn that produces no text (the "model returned no response" case
// every executor-level test in this suite relies on): prompt() schedules
// agent_start, agent_end and agent_settled on the next few microtasks, and subscribe() stores
// the callback so those events actually reach the caller.
//
// Tests that need text can set globalThis.__piMock = { replies: [...] }: each
// prompt() then streams the next reply as a text_delta, and the mock records the
// session options, the resource loader options, the settings overrides, the prompts sent and the dispose
// count on the same object. mock.events = [[...], ...] lists extra session events
// each prompt() emits before agent_end. mock.aborted counts abort() calls. An Error in replies makes that prompt() throw it.
// mock.handled(message, options, run) returns true when an extension handles that
// prompt(): no turn runs unless it calls run(). mock.beforeSettle(emit) runs between agent_end
// and agent_settled and can emit the events of a run that an extension continues.
export const createAgentSession = async (options) => {
  const mock = globalThis.__piMock;
  if (mock) {
    mock.options = options;
    mock.prompts = [];
    mock.overrides = [];
    mock.disposed = 0;
    mock.aborted ??= 0;
  }
  const listeners = [];
  const listener = (event) => { for (const cb of listeners) cb(event); };
  const run = async (message) => {
    listener({ type: "agent_start" });
    await Promise.resolve();
    if (mock) {
      mock.prompts.push(message);
      const reply = mock.replies.shift();
      if (reply instanceof Error) throw reply;
      if (reply) listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: reply } });
    }
    for (const event of mock?.events?.shift() ?? []) listener(event);
    listener({ type: "agent_end" });
    await mock?.beforeSettle?.(listener);
    listener({ type: "agent_settled" });
  };
  return {
    session: {
      sessionId: "mock-session",
      model: options.model,
      prompt: async (message, options) => {
        if (mock?.handled?.(message, options, () => run(message))) return;
        await run(message);
      },
      subscribe: (cb) => { listeners.push(cb); },
      dispose: () => { if (mock) mock.disposed++; },
      abort: async () => { if (mock) mock.aborted++; },
      settingsManager: { applyOverrides: (overrides) => { mock?.overrides.push(overrides); } },
    },
  };
};
export const ModelRuntime = {
  create: async () => {
    const keys = {};
    return { keys, setRuntimeApiKey: async (provider, key) => { keys[provider] = key; } };
  },
};
export const SessionManager = { inMemory: () => ({}) };
export const DefaultResourceLoader = class {
  constructor(options) {
    if (globalThis.__piMock) globalThis.__piMock.loaderOptions = options;
  }
  async reload() {}
  getSkills() { return { skills: globalThis.__piSkills ?? [], diagnostics: [] }; }
};
export const formatSkillsForPrompt = (skills) => skills.filter((skill) => !skill.disableModelInvocation).map((skill) => skill.name).join(" ");
// globalThis.__piSkills lists the skills that pi finds.
// globalThis.__piConfigDir renames the config folder, when set before the first import. globalThis.__piExtensions
// lists the extensions that pi knows.
export const CONFIG_DIR_NAME = globalThis.__piConfigDir ?? ".pi";
export const getAgentDir = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), CONFIG_DIR_NAME, "agent");
export const parseArgs = () => ({ projectTrustOverride: globalThis.__piTrust?.approve });
export const DefaultPackageManager = class {
  constructor({ settingsManager }) { this.trusted = settingsManager.projectTrusted; }
  async resolve(onMissing) {
    if ((await onMissing?.("npm:missing")) !== "skip") throw new Error("pi would install a missing package");
    return { extensions: (globalThis.__piExtensions ?? []).filter((e) => this.trusted || e.metadata.scope !== "project") };
  }
};
export const hasTrustRequiringProjectResources = (dir) => {
  const trust = globalThis.__piTrust;
  return trust ? trust.asked && dir === trust.dir : true;
};
export const ProjectTrustStore = class {
  get(dir) {
    const trust = globalThis.__piTrust;
    return dir === trust?.dir ? trust.saved ?? null : true;
  }
};
export const SettingsManager = { create: (_cwd, _agentDir, options) => ({ projectTrusted: options?.projectTrusted, getDefaultProjectTrust: () => globalThis.__piTrust?.fallback ?? "ask" }) };
