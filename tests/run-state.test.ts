// Tests that a failed run saves only persistOnFailure outputs and the next run with the same prompt restores them.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { registerExecutor } from "../executor/registry.js";
import { executePipeline } from "../executor/executor.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

let seen: Record<string, Array<Record<string, string>>> = {};
let failReview = false;

registerExecutor({
  type: "fake",
  async execute(step: any, ctx: any) {
    (seen[step.id] ??= []).push({ ...ctx.variables });
    if (step.id === "review" && failReview) {
      return { stepId: step.id, output: "", failed: true, failReason: "review failed", timestamp: Date.now() };
    }
    return { stepId: step.id, output: `${step.id} report`, timestamp: Date.now() };
  },
} as any, "global");

const pipeline = (persist: boolean) => [
  {
    id: "dev_loop",
    type: "loop",
    max: 1,
    outputEscapeCondition: { review: "review report" },
    children: [
      { id: "dev", type: "fake", ...(persist ? { persistOnFailure: true } : {}) },
      { id: "review", type: "fake" },
    ],
  },
];

async function run(steps: any[], prompt: string, fail: boolean) {
  seen = {};
  failReview = fail;
  return executePipeline(steps as any, prompt, "/pipelines/dev.json", { isDebug: false });
}

const originalCwd = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-state-test-"));
process.chdir(tmp);
const stateFile = path.join(tmp, ".pi", "state", "dev.json");

try {
  console.log("Failed run saves only persistOnFailure outputs");
  {
    const result = await run(pipeline(true), "item A", true);
    assert(result.failed === true, "run fails");
    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert(saved.userPrompt === "item A", "state keeps the user prompt");
    assert(JSON.stringify(Object.keys(saved.variables)) === JSON.stringify(["dev_loop:dev:output"]), "state keeps only the developer output");
  }

  console.log("\nRerun with the same prompt restores the saved output");
  {
    const result = await run(pipeline(true), "item A", false);
    assert(!result.failed, "run succeeds");
    assert(seen.dev[0]["dev_loop:dev:output"] === "dev report", "iteration 1 developer sees the restored report");
    assert(seen.dev[0]["dev_loop:review:output"] === undefined, "reviewer output is not restored");
    assert(seen.dev[0]["dev_loop:output"] === undefined, "loop summary is not restored");
    assert(!fs.existsSync(stateFile), "successful run deletes the state");
  }

  console.log("\nRerun with another prompt does not restore");
  {
    await run(pipeline(true), "item A", true);
    const result = await run(pipeline(true), "item B", false);
    assert(!result.failed, "run succeeds");
    assert(seen.dev[0]["dev_loop:dev:output"] === undefined, "iteration 1 developer starts without a report");
  }

  console.log("\nFailed run without persistOnFailure saves nothing");
  {
    await run(pipeline(false), "item A", true);
    assert(!fs.existsSync(stateFile), "no state file");
  }
} finally {
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
