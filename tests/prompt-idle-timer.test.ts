// Verifies that a finished prompt step leaves no timer behind, because a
// pending timer keeps "pi -p" running, and that the time limit still ends a
// step whose session never becomes idle: imports the real prompt.ts with the
// mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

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

const HOURS_2 = 2 * 60 * 60 * 1000;
const realSetTimeout = globalThis.setTimeout;

enterProjectWithPrompt("hello.md");

const VALIDATOR = path.join(process.cwd(), "check.sh");
fs.writeFileSync(VALIDATOR, 'grep -q done || { echo "say done"; exit 1; }');

const debugCtx: any = { isDebug: false };
const model: any = { id: "m", provider: "lmstudio" };
const usage: any = { record: () => {}, incomplete: () => {} };

const messageEnd = (stopReason: string) => ({
  type: "message_end",
  message: { role: "assistant", provider: "lmstudio", model: "m", stopReason, usage: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 } },
});

const pendingTimers = () => process.getActiveResourcesInfo().filter((type) => type === "Timeout").length;

async function run(replies: string[], events: any[][] = [], overrides: Record<string, any> = {}) {
  const mock: any = { replies: [...replies], events: [...events] };
  (globalThis as any).__piMock = mock;
  const step: any = { id: "p1", type: "prompt", path: "hello.md", retry: 0, ...overrides };
  const result = await executePrompt(step, "/tmp", {}, debugCtx, model, usage);
  delete (globalThis as any).__piMock;
  return { result, prompts: mock.prompts.length };
}

async function check(name: string, prompts: number, replies: string[], events?: any[][], overrides?: Record<string, any>) {
  const before = pendingTimers();
  const { result, prompts: sent } = await run(replies, events, overrides);
  const left = pendingTimers() - before;
  assert(result.output === "done" && sent === prompts, `${name}: answer kept after ${prompts} prompt(s)`);
  assert(left === 0, `${name}: no timer left (${left})`);
}

console.log("finished step: no timer left");

await check("plain answer", 1, ["done"]);
await check("compaction", 2, ["", "done"], [[{ type: "compaction_start" }, { type: "compaction_end", result: {} }]]);
await check("answer cut off", 2, ["", "done"], [[messageEnd("length")]]);
await check("thinking only", 2, ["", "done"], [[messageEnd("stop")]]);
await check("rejected by the validator", 2, ["wrong", "done"], [], { validator: VALIDATOR });

console.log("\nsession never idle: the time limit ends every wait");

const neverIdle = [{ type: "compaction_start" }];

async function checkLimit(name: string, prompts: number, replies: string[], events: any[][], overrides?: Record<string, any>) {
  let limits = 0;
  (globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => {
    if (ms === HOURS_2) limits++;
    return realSetTimeout(fn, ms === HOURS_2 ? 500 : ms, ...args);
  };
  const { result, prompts: sent } = await run(replies, events, overrides);
  globalThis.setTimeout = realSetTimeout;
  assert(result.output === "done" && sent === prompts && limits === prompts, `${name}: ${prompts} wait(s) with the 2-hour limit (${limits})`);
}

await checkLimit("plain answer", 1, ["done"], [neverIdle]);
await checkLimit("compaction", 2, ["", "done"], [[{ type: "compaction_start" }, { type: "compaction_end", result: {} }], neverIdle]);
await checkLimit("answer cut off", 2, ["", "done"], [[messageEnd("length")], neverIdle]);
await checkLimit("thinking only", 2, ["", "done"], [[messageEnd("stop")], neverIdle]);
await checkLimit("rejected by the validator", 2, ["wrong", "done"], [[], neverIdle], { validator: VALIDATOR });

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
