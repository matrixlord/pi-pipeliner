import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assemblePrompt, executePrompt } from "../executor/prompt.js";
import { UsageTracker } from "../executor/usage-tracker.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-role-"));
const cwd = process.cwd();
const usage = new UsageTracker().startStep(false);
fs.mkdirSync(path.join(dir, ".pi", "prompts"), { recursive: true });
fs.writeFileSync(path.join(dir, ".pi", "prompts", "role.md"), "You are the Reviewer agent.\n");
process.chdir(dir);
const basePath = path.join(dir, "pipeline.json");
const variables = { "user:prompt": "implement todo X", "loop:dev:output": "dev output" };
const devInput = '<input source="loop:dev:output">\ndev output\n</input>';
const userInput = '<input source="user:prompt">\n# Original user prompt\nimplement todo X\n</input>';

console.log("assemblePrompt — role file and inputs split");
{
  const a: any = assemblePrompt({ id: "r", type: "prompt", path: "role.md", prepend: "{loop:dev:output}", append: "{user:prompt}" } as any, basePath, variables, false, { injectTools: false });
  assert(a.systemPrompt === "You are the Reviewer agent.", "systemPrompt is the role file only");
  assert(a.userPrompt === `${devInput}\n\n${userInput}`, "userPrompt is prepend then append, without the role file");
  assert(a.promptUsed === `${devInput}\n\nYou are the Reviewer agent.\n\n\n${userInput}`, "promptUsed still holds every part in order");
}

console.log("\nassemblePrompt — no inputs keeps the role file as the user message");
{
  const a: any = assemblePrompt({ id: "r", type: "prompt", path: "role.md" } as any, basePath, variables, false, { injectTools: false });
  assert(a.systemPrompt === "", "no systemPrompt without inputs");
  assert(a.userPrompt === "You are the Reviewer agent.", "userPrompt is the role file");
}

console.log("\nassemblePrompt — tools context goes with the role file");
{
  const a: any = assemblePrompt({ id: "r", type: "prompt", path: "role.md", append: "{user:prompt}", tools: ["read"] } as any, basePath, variables, false, { injectTools: true });
  assert(a.systemPrompt.includes("tools: read") && a.systemPrompt.includes("You are the Reviewer agent."), "injected tools land in systemPrompt");
  assert(!a.userPrompt.includes("tools: read"), "injected tools stay out of userPrompt");
}

console.log("\nexecutePrompt — role appended to the system prompt, inputs sent as the user message");
{
  const mock: any = { replies: ["review done"] };
  (globalThis as any).__piMock = mock;
  const r: any = await executePrompt({ id: "r", type: "prompt", path: "role.md", append: "{user:prompt}" } as any, basePath, variables, { isDebug: false }, undefined, usage);
  assert(r.output === "review done", "step output returned");
  assert(mock.prompts.length === 1 && mock.prompts[0] === userInput, "only the inputs are sent as the user message");
  const append = mock.loaderOptions.appendSystemPromptOverride(["BASE"]);
  assert(append.length === 2 && append[0] === "BASE" && append[1] === "You are the Reviewer agent.", "role file appended after the base append prompts");
}

console.log("\nexecutePrompt — no inputs sends the role file as the user message");
{
  const mock: any = { replies: ["done"] };
  (globalThis as any).__piMock = mock;
  await executePrompt({ id: "r", type: "prompt", path: "role.md" } as any, basePath, variables, { isDebug: false }, undefined, usage);
  assert(mock.prompts[0] === "You are the Reviewer agent.", "role file sent as the user message");
  const append = mock.loaderOptions.appendSystemPromptOverride(["BASE"]);
  assert(append.length === 1 && append[0] === "BASE", "system prompt left unchanged");
}

delete (globalThis as any).__piMock;
process.chdir(cwd);
fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
