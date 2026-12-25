// Verifies the skills field: validation, the filter a prompt step gives to pi's
// resource loader, also inside a loop, and the skillsPrompt helper for plugins.
//
// Run via run-tests.sh (requires the mock hooks).

import { parsePipeline } from "../pipeline/parser.js";
import { executeStep } from "../executor/executor.js";
import { buildPluginHelpers } from "../executor/plugin-api.js";
import { enterProjectWithPrompt } from "./mocks/project.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const prompt = (overrides: Record<string, any> = {}) => ({ id: "p1", type: "prompt", path: "hello.md", ...overrides });
const loop = (child: any) => ({ id: "l", type: "loop", max: 1, outputEscapeCondition: { p1: "done" }, children: [child] });

console.log("skills field: parse-time validation");

const parse = (skills: unknown, wrap = (step: any) => step) => parsePipeline(JSON.stringify([wrap(prompt({ skills }))]));
for (const skills of [[], ["^frontend-", "^docs$"]]) {
  assert(parse(skills).success, `${JSON.stringify(skills)} accepted`);
}
for (const [skills, expected] of [
  ["^docs$", "skills must be an array of strings"],
  [null, "skills must be an array of strings"],
  [[""], "each entry in skills must be a non-empty string"],
  [[42], "each entry in skills must be a non-empty string"],
  [["docs", "("], "Invalid regular expression"],
] as Array<[unknown, string]>) {
  const { success, error } = parse(skills);
  assert(!success && error!.startsWith('Prompt step "p1": ') && error!.includes(expected), `${JSON.stringify(skills)} rejected: ${error}`);
}
const inLoop = parse(["("], loop);
assert(!inLoop.success && inLoop.error!.startsWith('Prompt step "p1" in loop "l": skills: '), "loop child: invalid expression rejected");

console.log("\nskills field: the session gets only the matching skills");

enterProjectWithPrompt("hello.md");

const debugCtx: any = {
  isDebug: false,
  model: { id: "default_model", provider: "lmstudio" },
  modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
};
const allSkills = ["docs", "docs-api", "frontend-form", "old-frontend-form"].map((name) => ({ name, disableModelInvocation: false }));
const names = (skills: typeof allSkills) => skills.map((skill) => skill.name).join(" ");

async function listedSkills(step: any): Promise<string> {
  const mock: any = { replies: ["done"] };
  (globalThis as any).__piMock = mock;
  await executeStep(step, "/tmp", {}, debugCtx);
  delete (globalThis as any).__piMock;
  const result = mock.loaderOptions.skillsOverride({ skills: allSkills, diagnostics: ["kept"] });
  assert(result.diagnostics[0] === "kept", "pi's skill diagnostics are kept");
  assert(names(result.skills) === names(allSkills), "every skill stays available for /skill:<name>");
  return names(result.skills.filter((skill: any) => !skill.disableModelInvocation));
}

const cases: Array<[Record<string, any>, string, string]> = [
  [{}, names(allSkills), "no skills field: all skills"],
  [{ skills: [] }, "", "empty list: no skills"],
  [{ skills: ["^docs$"] }, "docs", "anchored expression: exact name"],
  [{ skills: ["frontend"] }, "frontend-form old-frontend-form", "expression without anchors: part of the name"],
  [{ skills: ["^docs", "-api$", "^frontend-"] }, "docs docs-api frontend-form", "several expressions: each skill once, in pi's order"],
  [{ skills: ["DOCS", "nothing"] }, "", "case counts, no match: no skills"],
];
for (const [fields, expected, message] of cases) {
  const listed = await listedSkills(prompt(fields));
  assert(listed === expected, `${message} (got "${listed}")`);
}
assert(await listedSkills(loop(prompt({ skills: ["-api$"] }))) === "docs-api", "the filter applies to a step in a loop");

console.log("\nskillsPrompt helper: lists the skills that match");

(globalThis as any).__piSkills = allSkills;
const { skillsPrompt } = buildPluginHelpers();
assert(await skillsPrompt("/tmp") === names(allSkills), "without patterns: all skills");
assert(await skillsPrompt("/tmp", ["^docs"]) === "docs docs-api", "with patterns: only the matching skills");
assert(await skillsPrompt("/tmp", []) === "", "empty list: no skills");
(globalThis as any).__piSkills = [{ name: "docs", disableModelInvocation: true }];
assert(await skillsPrompt("/tmp", ["docs"]) === "", "a skill with disable-model-invocation is never listed");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
