// Verifies that every prompt file the check accepts is also found by the run:
// imports the real parser.ts and executor.ts with the mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as path from "path";
import { executePipeline } from "../executor/executor.js";
import { validatePipeline } from "../pipeline/parser.js";
import { findPromptFile } from "../executor/prompt.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

enterProjectWithPrompt("both.md");
const project = process.cwd();
const pipelineFile = path.join(project, ".pi", "pipelines", "p.json");
const absolute = path.join(project, "shared", "absolute.md");
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
write(path.join(project, ".pi", "prompts", "both.md"), "PROMPTS FOLDER");
write(path.join(project, ".pi", "pipelines", "both.md"), "PIPELINE FOLDER");
write(path.join(project, ".pi", "pipelines", "next.md"), "NEXT TO PIPELINE");
write(path.join(project, ".pi", "pipelines", "sub", "deep.md"), "SUBFOLDER");
write(absolute, "ABSOLUTE");

const prompt = (file: string): any => ({ id: "a", type: "prompt", path: file, retry: 1 });
const loop = (child: any): any => ({ id: "l", type: "loop", max: 1, outputEscapeCondition: { a: "DONE" }, children: [child] });

async function sentPrompt(step: any): Promise<string> {
  const checked = validatePipeline([step], pipelineFile);
  if (!checked.success) return `rejected: ${checked.errors}`;
  const mock: any = { replies: ["DONE"] };
  (globalThis as any).__piMock = mock;
  const debugCtx: any = {
    isDebug: false,
    model: { id: "default_model", provider: "lmstudio" },
    modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    ui: { notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {} },
  };
  try {
    const result = await executePipeline([step], "go", pipelineFile, debugCtx);
    return result.failed ? `failed: ${result.failReason}` : mock.prompts.join("\n");
  } catch (err: any) {
    return `thrown: ${err.message}`;
  } finally {
    delete (globalThis as any).__piMock;
  }
}

const cases: Array<[string, string, string]> = [
  ["an absolute path", absolute, "ABSOLUTE"],
  ["a file next to the pipeline file", "next.md", "NEXT TO PIPELINE"],
  ["a file in a folder next to the pipeline file", "sub/deep.md", "SUBFOLDER"],
  ["a file in both folders: .pi/prompts comes first", "both.md", "PROMPTS FOLDER"],
];

for (const [name, file, text] of cases) {
  console.log(name);
  const direct = await sentPrompt(prompt(file));
  assert(direct === text, `step: ${direct}`);
  const inLoop = await sentPrompt(loop(prompt(file)));
  assert(inLoop === text, `loop child: ${inLoop}`);
}

console.log("a file that exists nowhere");
for (const file of ["missing.md", path.join(project, "missing.md")]) {
  const answer = await sentPrompt(prompt(file));
  assert(answer.startsWith("rejected: ") && answer.includes("prompt file not found"), answer);
  let error = "";
  try { findPromptFile(file, pipelineFile); } catch (err: any) { error = err.message; }
  assert(error === `Prompt file not found: ${file}`, `findPromptFile: ${error}`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
// Every case leaves a MAX_WAIT_MS timer running in prompt.ts's Promise.race:
// exit explicitly so this short-lived test process ends.
process.exit(failed > 0 ? 1 : 0);
