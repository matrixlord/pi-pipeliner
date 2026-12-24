// Verifies that a prompt handled by a pi extension (a command or an input
// handler) fails the step without a retry instead of waiting for a model run
// that never starts, and that a run started by the extension is still used:
// imports the real prompt.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePrompt } from "../executor/prompt.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

// Shortens the waits: 10 seconds for a run to start to 1 second, 2 hours to 3 seconds.
const realSetTimeout = globalThis.setTimeout;
let limitReached = false;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) =>
  ms === 2 * 60 * 60 * 1000
    ? realSetTimeout(() => { limitReached = true; fn(); }, 3000)
    : realSetTimeout(fn, ms === 10_000 ? 1000 : ms, ...args);

const HANDLED = "a pi extension handled the prompt, the model was not called";

enterProjectWithPrompt("hello.md");
fs.writeFileSync(path.join(process.cwd(), ".pi", "prompts", "command.md"), "/deploy the app");
const VALIDATOR = path.join(process.cwd(), "check.sh");
fs.writeFileSync(VALIDATOR, 'grep -q done || { echo "/deploy is wrong"; exit 1; }');

const debugCtx: any = { isDebug: false };
const model: any = { id: "m", provider: "lmstudio" };
const usage: any = { record: () => {}, incomplete: () => {} };

const isCommand = (message: string, options: any) =>
  options?.expandPromptTemplates !== false && message.startsWith("/deploy ");

const compaction = [{ type: "compaction_start" }, { type: "compaction_end", result: {} }];

async function run(mock: any, overrides: Record<string, any> = {}) {
  let handled = 0;
  (globalThis as any).__piMock = {
    ...mock,
    handled: (message: string, options: any, start: () => void) => {
      if (!(mock.handles ?? isCommand)(message, options)) return false;
      handled++;
      mock.onHandled?.(start);
      return true;
    },
  };
  const state = (globalThis as any).__piMock;
  const step: any = { id: "p1", type: "prompt", path: "command.md", retry: 1, ...overrides };
  const result: any = await executePrompt(step, "/tmp", {}, debugCtx, model, usage);
  delete (globalThis as any).__piMock;
  return { result, handled, prompts: state.prompts, disposed: state.disposed };
}

async function checkFails(name: string, mock: any, overrides?: Record<string, any>) {
  limitReached = false;
  const { result, handled, disposed } = await run(mock, overrides);
  assert(!limitReached, `${name}: ends before the 2 hour limit`);
  assert(result.modelFailed === true && result.modelError === HANDLED, `${name}: step fails with the reason (${result.modelError})`);
  assert(handled === 1 && disposed === 1, `${name}: handled once, no retry (${handled}), session closed`);
}

async function checkAnswers(name: string, prompts: number, mock: any, overrides?: Record<string, any>) {
  const { result, prompts: sent } = await run(mock, overrides);
  assert(result.output === "done" && !result.modelFailed && sent.length === prompts, `${name}: answer kept after ${prompts} model run(s) (${result.output}, ${sent.length})`);
}

console.log("no model run: step fails");

await checkFails("command in the prompt file", { replies: [] });
await checkFails("command in append", { replies: [] }, { path: "hello.md", append: "/deploy it" });
await checkFails("input handler", { replies: [], handles: () => true }, { path: "hello.md" });
await checkFails("input handler on a validator text", { replies: ["wrong"], handles: (message: string) => message.includes("is wrong") }, { path: "hello.md", validator: VALIDATOR });
await checkFails("input handler on a continuation", { replies: [""], events: [compaction], handles: (() => { let calls = 0; return () => ++calls > 1; })() }, { path: "hello.md" });

console.log("\nmodel run started by the extension: answer used");

await checkAnswers("run started at once", 1, { replies: ["done"], onHandled: (start: () => void) => start() });
await checkAnswers("run started later", 1, { replies: ["done"], onHandled: (start: () => void) => realSetTimeout(start, 600) });
await checkAnswers("run started again after a compaction", 2, { replies: ["", "done"], events: [compaction], onHandled: (start: () => void) => realSetTimeout(start, 600) });
await checkAnswers("run continued by an extension before it settles", 1, {
  replies: ["do"],
  onHandled: (start: () => void) => start(),
  beforeSettle: async (emit: (event: any) => void) => {
    await new Promise((resolve) => realSetTimeout(resolve, 600));
    emit({ type: "agent_start" });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ne" } });
    emit({ type: "agent_end" });
  },
});

console.log("\nprompt not handled: sent to the model");

await checkAnswers("unknown command", 1, { replies: ["done"], handles: () => false });
await checkAnswers("validator text that looks like a command", 2, { replies: ["wrong", "done"] }, { path: "hello.md", validator: VALIDATOR });

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
