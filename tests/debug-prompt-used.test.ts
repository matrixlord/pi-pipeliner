// Verifies that the debug log has the complete prompt of a step, also when the
// step fails: imports the real executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePipeline } from "../executor/executor.js";
import { getLogPath, initDebugLogger, resetDebugLogger } from "../debug-logger.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("hello.md");
const pipelineFile = path.join(process.cwd(), ".pi", "pipelines", "x.json");
fs.mkdirSync(path.dirname(pipelineFile));
const REJECT = path.join(process.cwd(), "reject.sh");
fs.writeFileSync(REJECT, "echo wrong; exit 1");

const realSetTimeout = globalThis.setTimeout;
(globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => realSetTimeout(fn, ms === 10_000 ? 0 : ms, ...args);

async function check(name: string, overrides: Record<string, any>, replies: Array<string | Error>, fails: boolean): Promise<void> {
  (globalThis as any).__piMock = { replies };
  resetDebugLogger();
  initDebugLogger(pipelineFile);
  const step: any = { id: "a", type: "prompt", path: "hello.md", append: "{user:prompt}", retry: 1, ...overrides };
  const result: any = await executePipeline([step], "my request", pipelineFile, {
    isDebug: true,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    ui: { notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {} },
  } as any);
  const prompt: string = result.steps[0].promptUsed;
  const parts = fs.readFileSync(getLogPath()!, "utf8").split(`  prompt used (${prompt.length} chars):\n${prompt}\n`);
  assert(!!result.failed === fails && prompt.includes("my request") && parts.length === 2, `${name}: prompt logged once`);
}

console.log("Debug log of the prompt used");

await check("no answer", {}, ["", ""], true);
await check("model error", {}, [new Error("no key"), new Error("no key")], true);
await check("rejected answers", { validator: REJECT }, Array(10).fill("wrong answer"), true);
await check("successful step", {}, ["ok"], false);

resetDebugLogger();
console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
