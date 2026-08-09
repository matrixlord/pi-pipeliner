// Minimal mock of @earendil-works/pi-coding-agent for tests that import loop.ts/executor.ts directly.
//
// prompt.ts's idle-detection state machine only resolves once it observes an
// agent_start followed by an agent_end event from session.subscribe(). This mock
// simulates a turn that produces no text (the "model returned no response" case
// every executor-level test in this suite relies on): prompt() schedules
// agent_start then agent_end on the next few microtasks, and subscribe() stores
// the callback so those events actually reach the caller.
export const createAgentSession = async () => {
  let listener = () => {};
  return {
    session: {
      prompt: async () => {
        listener({ type: "agent_start" });
        await Promise.resolve();
        listener({ type: "agent_end" });
      },
      subscribe: (cb) => { listener = cb; },
      dispose: () => {},
      setAutoRetryEnabled: () => {},
    },
  };
};
export const SessionManager = { inMemory: () => ({}) };
export const DefaultResourceLoader = class {
  async reload() {}
};
export const getAgentDir = () => "/tmp";
