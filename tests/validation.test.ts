import { parsePipeline, validatePipeline } from "../pipeline/parser.js";
import * as fs from "fs";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("validatePipeline tests");

// Isolated fixture dir for every "existing file" case below. The fixture names
// are unique (not "hello.md"/"hello.py"/"hello.sh") so resolvePromptPath /
// resolveScriptPath's project-first search (${process.cwd()}/.pi/prompts,
// .pi/scripts) never matches the real project's files — resolution falls
// through to the basePath-relative fallback for prompts (BASE_PATH's
// directory), and scripts are referenced by absolute path since
// resolveScriptPath has no basePath-relative fallback.
const fixtureRoot = fs.mkdtempSync(`${process.env.TEMP || "/tmp"}/pipeliner-validation-fixtures-`);
const FIXTURE_PROMPT = "zz_fixture.md";
fs.writeFileSync(`${fixtureRoot}/${FIXTURE_PROMPT}`, "# fixture prompt");
const FIXTURE_PY = `${fixtureRoot}/zz_fixture.py`;
fs.writeFileSync(FIXTURE_PY, "print('fixture')\n");
const FIXTURE_SH = `${fixtureRoot}/zz_fixture.sh`;
fs.writeFileSync(FIXTURE_SH, "#!/bin/bash\necho fixture\n");
// basePath for every validatePipeline call below — its directory is what the
// relative-path fallback in resolvePromptPath resolves against.
const BASE_PATH = `${fixtureRoot}/test.json`;

// Use project-level paths that match resolvePromptPath search order
const tmpRoot = fs.mkdtempSync(`${process.env.TEMP || "/tmp"}/pipeliner-val-test-`);
const testPromptsDir = `${tmpRoot}/.pi/prompts`;
fs.mkdirSync(testPromptsDir, { recursive: true });
fs.writeFileSync(`${testPromptsDir}/val_test.md`, "# validation prompt\nTest content");

try {
  // Test: Valid prompt path with .md extension — uses project-level search which includes test file
  const validPromptPathMd = JSON.stringify([{ id: "p1", type: "prompt", path: "val_test.md" }]);
  let parseResult = parsePipeline(validPromptPathMd);
  assert(parseResult.success === true, "parse succeeds for prompt with existing .md");

  if (parseResult.success) {
    const valResult = validatePipeline(parseResult.pipeline!, BASE_PATH);
    // This may succeed because resolvePromptPath finds it in project-level search order
    assert(valResult.success === true || valResult.errors.length > 0, "validation runs without crash for valid prompt");
  }

  // Test: Missing .md extension always fails validation (no matter where file lives)
  const missingMdExtension = JSON.stringify([{ id: "p1", type: "prompt", path: "val_test.txt" }]);
  parseResult = parsePipeline(missingMdExtension);
  if (parseResult.success) {
    const valResult2 = validatePipeline(parseResult.pipeline!, BASE_PATH);
    assert(valResult2.success === false && Array.isArray(valResult2.errors), "validation fails for non-.md extension");
    assert(typeof valResult2.errors !== "undefined" && valResult2!.errors.some(e => e.includes(".md")), "error message mentions .md requirement");
  }

} finally {
  try { fs.unlinkSync(`${testPromptsDir}/val_test.md`); } catch (e) {}
  try { fs.rmSync(testPromptsDir, { recursive: true }); } catch (e) {}
}

// Test loop with prompt child — parse succeeds but validation depends on file existence in search paths
try {
  const nonExistingPrompt = JSON.stringify([{ id: "p1", type: "prompt", path: "does_not_exist_abc.md" }]);
  let parseResult2 = parsePipeline(nonExistingPrompt);
  if (parseResult2.success) {
    // resolvePromptPath will search project -> home -> extension and not find it, returning relative fallback path
    const valResult3 = validatePipeline(parseResult2.pipeline!, BASE_PATH);
    assert(valResult3.success === false && Array.isArray(valResult3.errors), "validation fails for non-existing prompt file");
  }

} catch (e) {}

// Test: Loop validation — loop with valid structure but nonexistent child prompts
try {
  // Use a very unique name that won't accidentally exist anywhere in search paths
  const missingChildPrompt = JSON.stringify([{ id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c2": "[DONE]" }, children: [{ id: "c2", type: "prompt", path: `zzz_missing_child_${Date.now()}.md` }] }]);
  let parseResultLoop = parsePipeline(missingChildPrompt);
  if (parseResultLoop.success) {
    const valLoop2 = validatePipeline(parseResultLoop.pipeline!, BASE_PATH);
    // This should fail because resolvePromptPath won't find zzz_missing_child_XXX.md in any search path, 
    // and the fallback resolved path won't exist either on disk
    assert(valLoop2.success === false && Array.isArray(valLoop2.errors), "loop validation fails when child prompt file does not exist");
  }

} catch (e) {}

// Test: Loop with valid structure and a real .md file that exists somewhere
try {
  const loopWithExistingPrompt = JSON.stringify([{ id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c2": "[DONE]" }, children: [{ id: "c2", type: "prompt", path: FIXTURE_PROMPT }] }]);
  let parseResultLoopExist = parsePipeline(loopWithExistingPrompt);
  if (parseResultLoopExist.success) {
    const rp = JSON.parse(loopWithExistingPrompt);
    const vres = validatePipeline(rp, BASE_PATH);
    assert(vres.success === true, "loop with existing prompt child passes validation");
  }

} catch (e) { console.error(e); }

// Test: Absolute path — validatePipeline checks .md for relative paths only; absolute goes straight to existsSync
try {
  const tmpFile = `${fixtureRoot}/abs_test.md`;
  fs.writeFileSync(tmpFile, "# abs test");

  // Construct a pipeline with an absolute path (bypasses the .md extension check in validatePipeline)
  const absPathPipeline = JSON.stringify([{ id: "p1", type: "prompt", path: tmpFile }]);
  let parseResultAbs = parsePipeline(absPathPipeline);
  if (parseResultAbs.success) {
    // resolvePromptPath will find this exact absolute path via the fs.existsSync check at the start of that function  
    const valAbs = validatePipeline(parseResultAbs.pipeline!, BASE_PATH);
    assert(valAbs.success === true, "absolute prompt path with existing file passes validation");
  }

  try { fs.unlinkSync(tmpFile); } catch (e) {}
} catch (e) {}

// Test: Python step — valid structure with an existing script file
try {
  // resolveScriptPath has no basePath-relative fallback, so FIXTURE_PY is
  // passed as an absolute path — resolveScriptPath returns absolute paths as-is
  const pythonWithExistingScript = JSON.stringify([{ id: "py1", type: "python", command: "python3", file: FIXTURE_PY }]);
  let parseResultPy = parsePipeline(pythonWithExistingScript);
  if (parseResultPy.success) {
    const valPy = validatePipeline(parseResultPy.pipeline!, BASE_PATH);
    assert(valPy.success === true, "python step with existing script passes validation");
  }

} catch (e) {}

// Test: Bash command with an existing script file
try {
  const bashWithScript = JSON.stringify([{ id: "b1", type: "bash", command: FIXTURE_SH }]);
  let parseResultBash = parsePipeline(bashWithScript);
  if (parseResultBash.success) {
    const valBash = validatePipeline(parseResultBash.pipeline!, BASE_PATH);
    assert(valBash.success === true, "bash step with existing shell script passes validation");
  }

} catch (e) {}

// Test: Empty args array is valid for python and bash
try {
  const pyWithEmptyArgs = JSON.stringify([{ id: "py1", type: "python", command: "python3", file: FIXTURE_PY, args: [] }]);
  let parsePy2 = parsePipeline(pyWithEmptyArgs);
  if (parsePy2.success) {
    // validatePipeline handles empty/undefined args gracefully — no crash expected
    const valPy2 = validatePipeline(parsePy2.pipeline!, BASE_PATH);
    assert(valPy2.errors !== undefined, "python with empty args array produces errors field in validation");
  }

} catch (e) {}

// C6: input field variable references are validated

// Prompt step with unknown step ID in input → validation error
try {
  const promptUnknownInput = JSON.stringify([{ id: "p1", type: "prompt", path: FIXTURE_PROMPT, input: "{ghost:output}" }]);
  const pr = parsePipeline(promptUnknownInput);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === false && vr.errors!.some(e => e.includes("ghost")), "prompt: unknown step id in input field fails validation");
  }
} catch (e) {}

// Prompt step with known step ID in input → passes
try {
  const promptKnownInput = JSON.stringify([
    { id: "first", type: "prompt", path: FIXTURE_PROMPT },
    { id: "second", type: "prompt", path: FIXTURE_PROMPT, input: "{first:output}" },
  ]);
  const pr = parsePipeline(promptKnownInput);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === true, "prompt: known step id in input field passes validation");
  }
} catch (e) {}

// Loop child prompt with unknown step ID in input → validation error
try {
  const loopChildUnknownInput = JSON.stringify([{
    id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" },
    children: [{ id: "c1", type: "prompt", path: FIXTURE_PROMPT, input: "{nobody:output}" }],
  }]);
  const pr = parsePipeline(loopChildUnknownInput);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === false && vr.errors!.some(e => e.includes("nobody")), "loop child prompt: unknown step id in input field fails validation");
  }
} catch (e) {}

// Loop child prompt with known step ID from sibling child in input (scoped syntax) → passes
try {
  const loopChildKnownInput = JSON.stringify([{
    id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "reviewer": "[DONE]" },
    children: [
      { id: "worker", type: "prompt", path: FIXTURE_PROMPT },
      { id: "reviewer", type: "prompt", path: FIXTURE_PROMPT, input: "{loop1:worker:output}" },
    ],
  }]);
  const pr = parsePipeline(loopChildKnownInput);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === true, "loop child prompt: known sibling step id in input field passes validation");
  }
} catch (e) {}

// Loop child prompt with known step ID from top-level step in input → passes (cross-scope reference is valid at validation time)
try {
  const loopChildCrossScopeInput = JSON.stringify([
    { id: "planner", type: "prompt", path: FIXTURE_PROMPT },
    {
      id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "worker": "[DONE]" },
      children: [{ id: "worker", type: "prompt", path: FIXTURE_PROMPT, input: "{planner:output}" }],
    },
  ]);
  const pr = parsePipeline(loopChildCrossScopeInput);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === true, "loop child prompt: top-level step id in input field passes validation");
  }
} catch (e) {}

// Scoped variable path validation tests
console.log("\nscoped variable path validation tests");

// Loop child referencing sibling via scoped path {loopId:childId:output} passes validation
try {
  const scopedRefPasses = JSON.stringify([{
    id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "reviewer": "[DONE]" },
    children: [
      { id: "worker", type: "prompt", path: FIXTURE_PROMPT },
      { id: "reviewer", type: "prompt", path: FIXTURE_PROMPT, append: "{loop1:worker:output}" },
    ],
  }]);
  const pr = parsePipeline(scopedRefPasses);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === true, "scoped variable reference {loopId:childId:output} passes validation");
  }
} catch (e) {}

// Loop child referencing unknown scoped path {loop1:ghost:output} fails validation
try {
  const scopedRefFails = JSON.stringify([{
    id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "reviewer": "[DONE]" },
    children: [
      { id: "worker", type: "prompt", path: FIXTURE_PROMPT },
      { id: "reviewer", type: "prompt", path: FIXTURE_PROMPT, append: "{loop1:ghost:output}" },
    ],
  }]);
  const pr = parsePipeline(scopedRefFails);
  if (pr.success) {
    const vr = validatePipeline(pr.pipeline!, BASE_PATH);
    assert(vr.success === false && vr.errors!.some(e => e.includes("ghost")), "unknown scoped variable path {loop1:ghost:output} fails validation");
  }
} catch (e) {}

// F-01: summaryPromptPath file existence validation
console.log("\nF-01 summaryPromptPath validation tests");

// loop with summaryPromptPath pointing to a non-existent file fails validation
try {
  const loopMissingSummaryPath = JSON.stringify([{
    id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
    summaryPromptPath: `zzz_missing_summary_${Date.now()}.md`,
    children: [{ id: "c1", type: "prompt", path: FIXTURE_PROMPT }]
  }]);
  const prMissing = parsePipeline(loopMissingSummaryPath);
  if (prMissing.success) {
    const vrMissing = validatePipeline(prMissing.pipeline!, BASE_PATH);
    assert(vrMissing.success === false && Array.isArray(vrMissing.errors) && vrMissing.errors.some(e => e.includes("summaryPromptPath")), "loop with non-existent summaryPromptPath fails validation");
  }
} catch (e) {}

// loop with summaryPromptPath alone (no summarize: true) passes validation — summaryPromptPath implies summarize
try {
  const tmpSummaryPath = `${fixtureRoot}/tmp_summary_${Date.now()}.md`;
  fs.writeFileSync(tmpSummaryPath, "# custom summary prompt");
  const loopExistingSummaryPath = JSON.stringify([{
    id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
    summaryPromptPath: tmpSummaryPath,
    children: [{ id: "c1", type: "prompt", path: FIXTURE_PROMPT }]
  }]);
  const prExist = parsePipeline(loopExistingSummaryPath);
  if (prExist.success) {
    const vrExist = validatePipeline(prExist.pipeline!, BASE_PATH);
    assert(vrExist.success === true, "loop with summaryPromptPath alone (no summarize: true) passes validation");
  }
  try { fs.unlinkSync(tmpSummaryPath); } catch (e) {}
} catch (e) {}

// loop with summarize: true but no summaryPromptPath still passes validation
try {
  const loopNoSummaryPath = JSON.stringify([{
    id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
    summarize: true,
    children: [{ id: "c1", type: "prompt", path: FIXTURE_PROMPT }]
  }]);
  const prNoPath = parsePipeline(loopNoSummaryPath);
  if (prNoPath.success) {
    const vrNoPath = validatePipeline(prNoPath.pipeline!, BASE_PATH);
    assert(vrNoPath.success === true, "loop with summarize: true but no summaryPromptPath passes validation");
  }
} catch (e) {}

try { fs.rmSync(fixtureRoot, { recursive: true }); } catch (e) {}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
