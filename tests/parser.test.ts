import { parsePipeline, extractVariables } from "../pipeline/parser.js";
import { getExecutor, registerExecutor } from "../executor/registry.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    console.log(`  PASS: ${message}`);
    passed++;
  } else {
    console.error(`  FAIL: ${message}`);
    failed++;
  }
}

console.log("parsePipeline tests");

const validPromptPipeline = JSON.stringify([
  { id: "step1", type: "prompt", path: "test.md" },
]);
let result = parsePipeline(validPromptPipeline);
assert(result.success === true, "valid prompt pipeline parses successfully");
if (result.success) assert((result.pipeline![0] as any).id === "step1", "pipeline has correct step id");

const validLoopPipeline = JSON.stringify([
  { id: "loop1", type: "loop", max: 5, outputEscapeCondition: { "child1": "[DONE]" }, children: [{ id: "child1", type: "prompt", path: "test.md" }] },
]);
result = parsePipeline(validLoopPipeline);
assert(result.success === true, "valid loop pipeline parses successfully");

const validMixedPipeline = JSON.stringify([
  { id: "p1", type: "prompt", path: "a.md" },
  { id: "w1", type: "wait" },
]);
result = parsePipeline(validMixedPipeline);
assert(result.success === true, "mixed step types pipeline parses successfully");

const invalidJson = "{ not valid json";
result = parsePipeline(invalidJson);
assert(result.success === false && result.error !== undefined, "invalid JSON returns error");

const nonArrayObject = '{"steps": []}';
result = parsePipeline(nonArrayObject);
assert(result.success === false && result.error!.includes("array"), "non-array JSON fails with array message");

const emptyArray = "[]";
result = parsePipeline(emptyArray);
assert(result.success === false, "empty array pipeline returns error");

const missingId = '[{"type":"prompt","path":"x.md"}]';
result = parsePipeline(missingId);
assert(result.success === false && result.error !== undefined, "step without id fails validation");

const invalidType = JSON.stringify([{ id: "s1", type: "invalid_type" }]);
result = parsePipeline(invalidType);
assert(result.success === false && result.error!.includes("Invalid"), "invalid step type returns error");

const duplicateIds = '[{"id":"dup","type":"prompt","path":"a.md"},{"id":"dup","type":"wait"}]';
result = parsePipeline(duplicateIds);
assert(result.success === false && result.error !== undefined, "duplicate ids at top level detected");

// Scoped uniqueness: same id at top level and inside a loop child is VALID (different scopes)
const crossScopeSameId = JSON.stringify([
  { id: "shared", type: "prompt", path: "a.md" },
  { id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "shared": "[DONE]" }, children: [{ id: "shared", type: "prompt", path: "a.md" }] },
]);
result = parsePipeline(crossScopeSameId);
assert(result.success === true, "same id in top-level and loop child is valid (different scopes)");

// Scoped uniqueness: duplicate id inside loop children is INVALID
const duplicateLoopChildren = JSON.stringify([
  { id: "top1", type: "prompt", path: "a.md" },
  { id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "child_dup": "[DONE]" }, children: [
    { id: "child_dup", type: "prompt", path: "a.md" },
    { id: "child_dup", type: "wait" },
  ]},
]);
result = parsePipeline(duplicateLoopChildren);
assert(result.success === false && result.error !== undefined, "duplicate ids inside loop children detected");

// Scoped uniqueness: same child id in two different loops is VALID (different scopes)
const sameChildIdInDifferentLoops = JSON.stringify([
  { id: "loop1", type: "loop", max: 2, outputEscapeCondition: { "worker": "[DONE]" }, children: [{ id: "worker", type: "prompt", path: "a.md" }] },
  { id: "loop2", type: "loop", max: 2, outputEscapeCondition: { "worker": "[DONE]" }, children: [{ id: "worker", type: "prompt", path: "a.md" }] },
]);
result = parsePipeline(sameChildIdInDifferentLoops);
assert(result.success === true, "same id in children of two different loops is valid (different scopes)");

const promptMissingPath = JSON.stringify([{ id: "p1", type: "prompt" }]);
result = parsePipeline(promptMissingPath);
assert(result.success === false && result.error !== undefined, "prompt without path fails validation");

const promptEmptyAppend = '[{"id":"p1","type":"prompt","path":"test.md","append":""}]';
result = parsePipeline(promptEmptyAppend);
assert(result.success === false && result.error!.includes("non-empty"), "empty append string rejected");

const promptNonEmptyAppendOK = '[{"id":"p1","type":"prompt","path":"test.md","append":"text"}]';
result = parsePipeline(promptNonEmptyAppendOK);
assert(result.success === true, "non-empty append accepted");

const promptEmptyPrepend = JSON.stringify([{ id: "p1", type: "prompt", path: "x.md", prepend: "" }]);
result = parsePipeline(promptEmptyPrepend);
assert(result.success === false && result.error!.includes("non-empty"), "empty prepend string rejected");

const promptNonEmptyPrependOK = JSON.stringify([{ id: "p1", type: "prompt", path: "x.md", prepend: "text" }]);
result = parsePipeline(promptNonEmptyPrependOK);
assert(result.success === true, "non-empty prepend accepted");

// Loop child append/prepend consistency (C9: same rule as top-level)
const loopChildEmptyAppend = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", append: "" }] }]);
result = parsePipeline(loopChildEmptyAppend);
assert(result.success === false && result.error!.includes("non-empty"), "loop child: empty append string rejected");

const loopChildEmptyPrepend = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", prepend: "" }] }]);
result = parsePipeline(loopChildEmptyPrepend);
assert(result.success === false && result.error!.includes("non-empty"), "loop child: empty prepend string rejected");

const loopChildNonEmptyAppendOK = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", append: "text" }] }]);
result = parsePipeline(loopChildNonEmptyAppendOK);
assert(result.success === true, "loop child: non-empty append accepted");

const loopChildNonEmptyPrependOK = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", prepend: "text" }] }]);
result = parsePipeline(loopChildNonEmptyPrependOK);
assert(result.success === true, "loop child: non-empty prepend accepted");

// Array append/prepend: top-level prompt steps
console.log("\narray append/prepend tests");

const promptArrayAppendOK = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", append: ["line one", "line two"] }]);
result = parsePipeline(promptArrayAppendOK);
assert(result.success === true, "array append with valid strings accepted");

const promptArrayPrependOK = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", prepend: ["line one", "line two"] }]);
result = parsePipeline(promptArrayPrependOK);
assert(result.success === true, "array prepend with valid strings accepted");

const promptSingleElementArrayAppend = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", append: ["only one"] }]);
result = parsePipeline(promptSingleElementArrayAppend);
assert(result.success === true, "single-element array append accepted");

const promptEmptyArrayAppend = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", append: [] }]);
result = parsePipeline(promptEmptyArrayAppend);
assert(result.success === false && result.error!.includes("non-empty"), "empty array append rejected");

const promptEmptyArrayPrepend = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", prepend: [] }]);
result = parsePipeline(promptEmptyArrayPrepend);
assert(result.success === false && result.error!.includes("non-empty"), "empty array prepend rejected");

const promptArrayAppendEmptyElement = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", append: ["valid", ""] }]);
result = parsePipeline(promptArrayAppendEmptyElement);
assert(result.success === false && result.error!.includes("non-empty"), "array append with empty string element rejected");

const promptArrayPrependEmptyElement = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", prepend: ["valid", ""] }]);
result = parsePipeline(promptArrayPrependEmptyElement);
assert(result.success === false && result.error!.includes("non-empty"), "array prepend with empty string element rejected");

// Array append/prepend: loop child prompt steps
const loopChildArrayAppendOK = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", append: ["line one", "line two"] }] }]);
result = parsePipeline(loopChildArrayAppendOK);
assert(result.success === true, "loop child: array append with valid strings accepted");

const loopChildArrayPrependOK = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", prepend: ["line one", "line two"] }] }]);
result = parsePipeline(loopChildArrayPrependOK);
assert(result.success === true, "loop child: array prepend with valid strings accepted");

const loopChildEmptyArrayAppend = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", append: [] }] }]);
result = parsePipeline(loopChildEmptyArrayAppend);
assert(result.success === false && result.error!.includes("non-empty"), "loop child: empty array append rejected");

const loopChildEmptyArrayPrepend = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", prepend: [] }] }]);
result = parsePipeline(loopChildEmptyArrayPrepend);
assert(result.success === false && result.error!.includes("non-empty"), "loop child: empty array prepend rejected");

const loopChildArrayAppendEmptyElement = JSON.stringify([{ id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md", append: ["ok", ""] }] }]);
result = parsePipeline(loopChildArrayAppendEmptyElement);
assert(result.success === false && result.error!.includes("non-empty"), "loop child: array append with empty string element rejected");

const loopInvalidMaxZero = JSON.stringify([{ id: "l1", type: "loop", max: 0, outputEscapeCondition: { "c1": "X" }, children: [{ id: "c1", type: "prompt", path: "a.md" }] }]);
result = parsePipeline(loopInvalidMaxZero);
assert(result.success === false && result.error !== undefined, "loop with max=0 fails");

const loopNegativeMax = JSON.stringify([{ id: "l1", type: "loop", max: -5, outputEscapeCondition: { "c1": "X" }, children: [{ id: "c1", type: "prompt", path: "a.md" }] }]);
result = parsePipeline(loopNegativeMax);
assert(result.success === false && result.error !== undefined, "loop with negative max fails");

for (const max of ["1.5", "0.5", "1e999", '"2"']) {
  const loop = `{ "id": "l1", "type": "loop", "max": ${max}, "outputEscapeCondition": { "c1": "X" }, "children": [{ "id": "c1", "type": "wait" }] }`;
  result = parsePipeline(`[${loop}]`);
  assert(result.success === false && result.error === 'Loop step "l1" max must be a positive integer', `loop with max=${max} fails`);
  result = parsePipeline(`[{ "id": "outer", "type": "loop", "max": 2, "outputEscapeCondition": { "l1": "X" }, "children": [${loop}] }]`);
  assert(result.success === false && result.error === 'Loop step "l1" (nested in "outer") max must be a positive integer', `nested loop with max=${max} fails`);
}

for (const max of ["1", "2.0"]) {
  result = parsePipeline(`[{ "id": "l1", "type": "loop", "max": ${max}, "outputEscapeCondition": { "c1": "X" }, "children": [{ "id": "c1", "type": "prompt", "path": "a.md" }] }]`);
  assert(result.success === true, `loop with max=${max} accepted`);
}

const loopMissingOutputEscCond = JSON.stringify([{ id: "l1", type: "loop", max: 5, children: [{ id: "c1", type: "prompt", path: "a.md" }] }]);
result = parsePipeline(loopMissingOutputEscCond);
assert(result.success === false && result.error !== undefined, "loop without outputEscapeCondition fails");

const loopEmptyChildren = JSON.stringify([{ id: "l1", type: "loop", max: 5, outputEscapeCondition: { "c1": "[DONE]" }, children: [] }]);
result = parsePipeline(loopEmptyChildren);
assert(result.success === false && result.error !== undefined, "loop with empty children array fails");

// Note: parsePipeline only validates top-level step fields, not recursive nested loop children
const loopNestedWithChildrenOK = JSON.stringify([{ id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner_loop": "[STOP]" }, children: [{ id: "inner_loop", type: "prompt", path: "test.md" }] }]);
result = parsePipeline(loopNestedWithChildrenOK);
assert(result.success === true, "nested prompt child in loop passes parse validation at top level");

const promptEmptyInputEscapeCondition = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", inputEscapeCondition: "" }]);
result = parsePipeline(promptEmptyInputEscapeCondition);
assert(result.success === false && result.error!.includes("empty"), "empty inputEscapeCondition rejected for prompt");

const loopEmptyInputEscapeCond = JSON.stringify([{ id: "l1", type: "loop", max: 5, outputEscapeCondition: { "c1": "[DONE]" }, children: [{ id: "c1", type: "prompt", path: "a.md" }], inputEscapeCondition: "" }]);
result = parsePipeline(loopEmptyInputEscapeCond);
assert(result.success === false && result.error!.includes("empty"), "empty inputEscapeCondition rejected for loop");

// tools field on prompt steps
const promptWithValidTools = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", tools: ["read", "grep", "find", "ls"] }]);
result = parsePipeline(promptWithValidTools);
assert(result.success === true, "prompt with valid tools array parses");

const promptWithSingleTool = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", tools: ["read"] }]);
result = parsePipeline(promptWithSingleTool);
assert(result.success === true, "prompt with single tool parses");

const promptWithEmptyTools = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", tools: [] }]);
result = parsePipeline(promptWithEmptyTools);
assert(result.success === true, "prompt with empty tools array is valid (means no tools allowed)");

const promptWithNonStringTool = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", tools: ["read", 42] }]);
result = parsePipeline(promptWithNonStringTool);
assert(result.success === false && result.error!.includes("non-empty string"), "prompt with non-string tool entry rejected");

const promptWithWhitespaceTool = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", tools: ["read", "   "] }]);
result = parsePipeline(promptWithWhitespaceTool);
assert(result.success === false && result.error!.includes("non-empty string"), "prompt with whitespace-only tool entry rejected");

const promptWithNonArrayTools = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", tools: "read" }]);
result = parsePipeline(promptWithNonArrayTools);
assert(result.success === false && result.error!.includes("tools must be an array"), "prompt with non-array tools rejected");

const promptWithoutTools = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md" }]);
result = parsePipeline(promptWithoutTools);
assert(result.success === true, "prompt without tools field still parses (full access default)");

// tools on loop child prompt steps
const loopChildWithEmptyTools = JSON.stringify([{
  id: "l1", type: "loop", max: 1, outputEscapeCondition: { "p1": "[STOP]" },
  children: [{ id: "p1", type: "prompt", path: "test.md", tools: [] }]
}]);
result = parsePipeline(loopChildWithEmptyTools);
assert(result.success === true, "loop child prompt with empty tools array is valid");

const loopChildWithValidTools = JSON.stringify([{
  id: "l1", type: "loop", max: 1, outputEscapeCondition: { "p1": "[STOP]" },
  children: [{ id: "p1", type: "prompt", path: "test.md", tools: ["read", "grep"] }]
}]);
result = parsePipeline(loopChildWithValidTools);
assert(result.success === true, "loop child prompt with valid tools array parses");

const loopChildWithNonArrayTools = JSON.stringify([{
  id: "l1", type: "loop", max: 1, outputEscapeCondition: { "p1": "[STOP]" },
  children: [{ id: "p1", type: "prompt", path: "test.md", tools: "read" }]
}]);
result = parsePipeline(loopChildWithNonArrayTools);
assert(result.success === false && result.error!.includes("tools must be an array"), "loop child prompt with non-array tools rejected");

// extractVariables: multi-segment variable references
console.log("\nextractVariables multi-segment tests");

const twoSegment = extractVariables("{loop1:child1:output}");
assert(twoSegment.length === 1 && twoSegment[0].id === "loop1:child1" && twoSegment[0].type === "output", "extractVariables: {loop1:child1:output} → id=loop1:child1, type=output");

const threeSegment = extractVariables("{a:b:c:output}");
assert(threeSegment.length === 1 && threeSegment[0].id === "a:b:c" && threeSegment[0].type === "output", "extractVariables: {a:b:c:output} → id=a:b:c, type=output");

const mixedSegments = extractVariables("{step1:output} and {loop1:child1:output}");
assert(mixedSegments.length === 2 && mixedSegments[0].id === "step1" && mixedSegments[1].id === "loop1:child1", "extractVariables: mixed single and multi-segment variables");

// parsePipeline: nested loop validation (IC-07)
console.log("\nnested loop structural validation tests");

const nestedLoopMaxZero = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 0, outputEscapeCondition: { "child1": "[DONE]" },
    children: [{ id: "child1", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(nestedLoopMaxZero);
assert(result.success === false && result.error !== undefined, "parsePipeline rejects nested loop with max=0");

const nestedLoopMissingOutputEsc = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5,
    children: [{ id: "child1", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(nestedLoopMissingOutputEsc);
assert(result.success === false && result.error !== undefined, "parsePipeline rejects nested loop missing outputEscapeCondition");

const nestedLoopEmptyChildren = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "child1": "[DONE]" },
    children: []
  }]
}]);
result = parsePipeline(nestedLoopEmptyChildren);
assert(result.success === false && result.error !== undefined, "parsePipeline rejects nested loop with empty children");

const validNestedLoop = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "child1": "[DONE]" }, summary: {},
    children: [{ id: "child1", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(validNestedLoop);
assert(result.success === true, "parsePipeline accepts valid nested loop inside a loop");

// IC-13 / S-03: whitespace inputEscapeCondition on a child inside loop
const childWhitespaceInputEsc = JSON.stringify([{
  id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "p1": "[DONE]" },
  children: [{
    id: "p1", type: "prompt", path: "a.md",
    inputEscapeCondition: "   "
  }]
}]);
result = parsePipeline(childWhitespaceInputEsc);
assert(result.success === false && result.error !== undefined, "parsePipeline rejects whitespace inputEscapeCondition on a child inside loop");

// F-01: summary object parse-time validation
console.log("\nF-01 summary object parse tests");

const loopWithSummary = (summary: any) => JSON.stringify([{
  id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
  summary,
  children: [{ id: "c1", type: "prompt", path: "test.md" }]
}]);
const summaryError = (summary: any) => {
  const r = parsePipeline(loopWithSummary(summary));
  return r.success ? null : r.error!;
};

assert(summaryError({}) === null, "empty summary object accepted (prompt type, built-in prompt)");
assert(summaryError({ type: "prompt", path: "my-summary.md", validator: "v.sh", wordLimit: 60 }) === null, "full common fields accepted");
assert(summaryError({ model: "anthropic/claude-haiku", effort: "low" }) === null, "prompt model and effort accepted");
for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
  assert(summaryError({ effort: level }) === null, `prompt effort "${level}" accepted`);
}

const rejected: Array<[any, string, string]> = [
  [true, "summary must be an object", "non-object summary"],
  [[], "summary must be an object", "array summary"],
  [null, "summary must be an object", "null summary"],
  [{ type: " " }, "summary.type must be a non-empty string", "blank type"],
  [{ type: "wait" }, 'summary.type "wait" has no executor that supports summaries', "type without summarize hook"],
  [{ type: "nope" }, 'summary.type "nope" has no executor that supports summaries', "unknown type"],
  [{ path: "" }, "summary.path must be a non-empty string ending with .md", "empty path"],
  [{ path: "my-summary.txt" }, "summary.path must be a non-empty string ending with .md", "non-.md path"],
  [{ validator: " " }, "summary.validator must be a non-empty string", "blank validator"],
  [{ wordLimit: 0 }, "summary.wordLimit must be a positive integer", "wordLimit 0"],
  [{ wordLimit: -1 }, "summary.wordLimit must be a positive integer", "wordLimit -1"],
  [{ wordLimit: 1.5 }, "summary.wordLimit must be a positive integer", "float wordLimit"],
  [{ wordLimit: "300" }, "summary.wordLimit must be a positive integer", "string wordLimit"],
  [{ model: "haiku" }, 'summary.model must be in "provider/model-id" form', "prompt model without provider"],
  [{ model: "anthropic/" }, 'summary.model must be in "provider/model-id" form', "prompt model without id"],
  [{ model: 5 }, 'summary.model must be in "provider/model-id" form', "non-string prompt model"],
  [{ effort: "huge" }, "summary.effort must be one of off, minimal, low, medium, high, xhigh, max", "unknown prompt effort"],
];
for (const [summary, expected, name] of rejected) {
  const err = summaryError(summary);
  assert(err !== null && err.includes(expected), `${name} rejected`);
}
assert(summaryError({ effort: "huge" })!.startsWith('Loop step "loop1": summary.effort'), "executor-specific error names the loop");

for (const legacy of ["summarize", "summaryWordLimit", "summaryPromptPath", "summaryValidator"]) {
  const r = parsePipeline(JSON.stringify([{
    id: "loop1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
    [legacy]: legacy === "summarize" ? true : legacy === "summaryWordLimit" ? 300 : "x.md",
    children: [{ id: "c1", type: "prompt", path: "test.md" }]
  }]));
  assert(!r.success && r.error!.includes(`${legacy} is no longer supported; use the summary object`), `legacy field ${legacy} rejected with migration hint`);
}

const nestedLoopBadSummary = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "c1": "[DONE]" },
    summary: { wordLimit: 0 },
    children: [{ id: "c1", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(nestedLoopBadSummary);
assert(result.success === false && result.error!.includes("summary.wordLimit"), "parsePipeline rejects bad summary on nested loop");

// S-15: outputEscapeCondition object form validation
console.log("\nS-15 outputEscapeCondition object form tests");

// Valid single-key object → passes parse
const oecSingleKey = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecSingleKey);
assert(result.success === true, "OEC: single-key object passes parse");

// Valid multi-key object → passes parse
const oecMultiKey = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "c1": "DONE", "c2": "OK" },
  children: [{ id: "c1", type: "prompt", path: "a.md" }, { id: "c2", type: "prompt", path: "b.md" }]
}]);
result = parsePipeline(oecMultiKey);
assert(result.success === true, "OEC: multi-key object passes parse");

// String value → parse error ("must be a non-null, non-array object")
const oecStringForm = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: "[DONE]",
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecStringForm);
assert(result.success === false && result.error!.includes("non-null, non-array object"), "OEC: string value rejected");

// Array value → parse error
const oecArrayForm = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: ["DONE"],
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecArrayForm);
assert(result.success === false && result.error!.includes("non-null, non-array object"), "OEC: array value rejected");

// Empty object → parse error ("must have at least one entry")
const oecEmptyObject = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: {},
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecEmptyObject);
assert(result.success === false && result.error!.includes("at least one entry"), "OEC: empty object rejected");

// Whitespace-only value → parse error
const oecWhitespaceVal = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "c1": "   " },
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecWhitespaceVal);
assert(result.success === false && result.error!.includes("value must be a non-empty string"), "OEC: whitespace-only value rejected");

// Whitespace-only key → parse error
const oecWhitespaceKey = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "   ": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecWhitespaceKey);
assert(result.success === false && result.error!.includes("keys must be non-empty strings"), "OEC: whitespace-only key rejected");

// Key not matching any child step ID → parse error with exact message
const oecBadKey = JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "no_such_child": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
result = parsePipeline(oecBadKey);
assert(
  result.success === false && result.error === `Loop step "l1" outputEscapeCondition["no_such_child"]: no direct child step with this id`,
  "OEC: unrecognized key rejected with exact error message"
);

// Nested loop: valid object OEC passes
const oecNestedSingleKey = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "worker": "[DONE]" }, summary: {},
    children: [{ id: "worker", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(oecNestedSingleKey);
assert(result.success === true, "OEC: nested loop single-key object passes parse");

// Nested loop: string OEC rejected
const oecNestedStringForm = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: "[DONE]",
    children: [{ id: "worker", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(oecNestedStringForm);
assert(result.success === false && result.error!.includes("non-null, non-array object"), "OEC: nested loop string value rejected");

// Nested loop: unrecognized key rejected
const oecNestedBadKey = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "no_such": "[DONE]" },
    children: [{ id: "worker", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(oecNestedBadKey);
assert(result.success === false && result.error!.includes("no direct child step with this id"), "OEC: nested loop unrecognized key rejected");

// Nested loop: empty object OEC rejected
const oecNestedEmptyObject = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: {},
    children: [{ id: "worker", type: "prompt", path: "test.md" }]
  }]
}]);
result = parsePipeline(oecNestedEmptyObject);
assert(result.success === false && result.error!.includes("at least one entry"), "OEC: nested loop empty object rejected");

console.log("\nOEC on a child without output tests");

const worker = { id: "worker", type: "prompt", path: "a.md" };
const waitChild = { id: "w", type: "wait" };
const innerLoop = (extra: any = {}) => ({ id: "inner", type: "loop", max: 2, outputEscapeCondition: { worker: "[DONE]" }, children: [worker], ...extra });
const endingOn = (condition: any, children: any[], extra: any = {}) => ({ id: "l1", type: "loop", max: 3, outputEscapeCondition: condition, children, ...extra });
const waitError = 'outputEscapeCondition["w"]: a wait step has no output, so the loop can never end';
const innerError = 'outputEscapeCondition["inner"]: a loop without summary has no output, so the loop can never end';

for (const [step, error, name] of [
  [endingOn({ w: "X" }, [worker, waitChild]), waitError, "wait step"],
  [endingOn({ worker: "X", w: "X" }, [worker, waitChild]), waitError, "wait step next to a step with output"],
  [endingOn({ inner: "X" }, [innerLoop()]), innerError, "loop without summary"],
  [endingOn({ w: "X" }, [worker, waitChild], { input: "{user:prompt}" }), waitError, "wait step, input without inputEscapeCondition"],
  [endingOn({ w: "X" }, [worker, waitChild], { inputEscapeCondition: "STOP" }), waitError, "wait step, inputEscapeCondition without input"],
  [endingOn({ w: "X" }, [worker, waitChild], { input: "", inputEscapeCondition: "STOP" }), waitError, "wait step, empty input"],
] as Array<[any, string, string]>) {
  result = parsePipeline(JSON.stringify([step]));
  assert(result.error === `Loop step "l1" ${error}`, `OEC: ${name} rejected`);
}
result = parsePipeline(JSON.stringify([endingOn({ inner: "X" }, [innerLoop({ outputEscapeCondition: { w: "X" }, children: [waitChild], summary: {} })])]));
assert(result.error === `Loop step "inner" (nested in "l1") ${waitError}`, "OEC: wait step rejected in a nested loop");
result = parsePipeline(JSON.stringify([endingOn({ inner: "X" }, [innerLoop({ max: 0 })])]));
assert(result.error === 'Loop step "inner" (nested in "l1") max must be a positive integer', "OEC: an error in the child is reported first");

for (const [step, name] of [
  [endingOn({ inner: "X" }, [innerLoop({ summary: {} })]), "loop with summary"],
  [endingOn({ worker: "X" }, [worker, waitChild, innerLoop()]), "children without output that are not named"],
  [endingOn({ worker: "X" }, [worker, { id: "toString", type: "wait" }]), "wait step with the id toString that is not named"],
  [endingOn({ w: "X" }, [worker, waitChild], { input: "{l1:worker:output}", inputEscapeCondition: "STOP" }), "wait step in a loop that can end through input"],
  [endingOn({ inner: "X" }, [innerLoop()], { input: "{l1:inner:worker:output}", inputEscapeCondition: "STOP" }), "loop without summary in a loop that can end through input"],
] as Array<[any, string]>) {
  assert(parsePipeline(JSON.stringify([step])).success === true, `OEC: ${name} accepted`);
}

const builtinWait = getExecutor("wait")!;
registerExecutor({ type: "wait", async execute(step: any) { return { stepId: step.id, output: "X" }; } }, "local");
assert(parsePipeline(JSON.stringify([endingOn({ w: "X" }, [waitChild])])).success === true, "OEC: wait type replaced by an extension accepted");
registerExecutor(builtinWait, "builtin");

console.log("\nLoop isolated field tests");

const loopWithIsolated = (isolated: any) => JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" }, isolated,
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
assert(parsePipeline(loopWithIsolated(true)).success === true, "isolated: true accepted");
assert(parsePipeline(loopWithIsolated(false)).success === true, "isolated: false accepted");
for (const bad of ["true", 1, null, {}]) {
  result = parsePipeline(loopWithIsolated(bad));
  assert(result.success === false && result.error!.includes('Loop step "l1" isolated must be a boolean'), `isolated ${JSON.stringify(bad)} rejected`);
}
result = parsePipeline(JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "c1": "[DONE]" }, isolated: "yes",
    children: [{ id: "c1", type: "prompt", path: "a.md" }]
  }]
}]));
assert(result.success === false && result.error!.includes("isolated must be a boolean"), "nested loop non-boolean isolated rejected");

console.log("\nLoop greedy field tests");

const loopWithGreedy = (greedy: any) => JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" }, greedy,
  children: [{ id: "c1", type: "prompt", path: "a.md" }]
}]);
assert(parsePipeline(loopWithGreedy(true)).success === true, "greedy: true accepted");
assert(parsePipeline(loopWithGreedy(false)).success === true, "greedy: false accepted");
for (const bad of ["true", 1, null, {}]) {
  result = parsePipeline(loopWithGreedy(bad));
  assert(result.success === false && result.error!.includes('Loop step "l1" greedy must be a boolean'), `greedy ${JSON.stringify(bad)} rejected`);
}

console.log("\nLoop child async field tests");

const loopWithAsyncChild = (async: any) => JSON.stringify([{
  id: "l1", type: "loop", max: 3, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md" }, { id: "c2", type: "prompt", path: "b.md", async }]
}]);
assert(parsePipeline(loopWithAsyncChild(true)).success === true, "async: true accepted on a loop child");
assert(parsePipeline(loopWithAsyncChild(false)).success === true, "async: false accepted on a loop child");
for (const bad of ["true", 1, null, {}]) {
  result = parsePipeline(loopWithAsyncChild(bad));
  assert(result.success === false && result.error!.includes('Step "c2" in loop "l1": async must be a boolean'), `async ${JSON.stringify(bad)} rejected`);
}
for (const step of [
  { id: "p1", type: "prompt", path: "a.md", async: true },
  { id: "p2", type: "prompt", path: "b.md", async: false },
  { id: "l1", type: "loop", max: 1, outputEscapeCondition: { c1: "x" }, async: true, children: [{ id: "c1", type: "prompt", path: "a.md" }] },
]) {
  assert(parsePipeline(JSON.stringify([step])).success === true, `top-level ${step.type} step with boolean async accepted`);
}
for (const bad of ["true", 1, null, {}]) {
  result = parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "a.md", async: bad }]));
  assert(result.success === false && result.error!.includes('prompt step "p1": async must be a boolean'), `top-level async ${JSON.stringify(bad)} rejected`);
}

console.log("\nInput field type tests");

const inputFieldSteps = (extra: any): any[] => [
  { id: "p1", type: "prompt", path: "a.md", ...extra },
  { id: "l1", type: "loop", max: 1, outputEscapeCondition: { c1: "x" }, summary: {}, children: [{ id: "c1", type: "prompt", path: "a.md" }], ...extra },
];
const inLoop = (child: any) => ({ id: "outer", type: "loop", max: 1, outputEscapeCondition: { [child.id]: "x" }, children: [child] });
for (const field of ["input", "inputEscapeCondition"]) {
  for (const bad of [["STOP"], [], {}, 5, 0, true, false, null]) {
    for (const step of inputFieldSteps({ input: "STOP", inputEscapeCondition: "STOP", [field]: bad })) {
      result = parsePipeline(JSON.stringify([step]));
      assert(result.error === `${step.type} step "${step.id}": ${field} must be a string`, `${field} ${JSON.stringify(bad)} rejected on a ${step.type} step`);
      result = parsePipeline(JSON.stringify([inLoop(step)]));
      assert(result.error === `Step "${step.id}" in loop "outer": ${field} must be a string`, `${field} ${JSON.stringify(bad)} rejected on a ${step.type} step in a loop`);
    }
  }
}
for (const good of [{ input: "a", inputEscapeCondition: "b" }, { input: "", inputEscapeCondition: "b" }, { input: "a" }, { inputEscapeCondition: "b" }]) {
  for (const step of inputFieldSteps(good)) {
    assert(parsePipeline(JSON.stringify([step])).success && parsePipeline(JSON.stringify([inLoop(step)])).success, `${JSON.stringify(good)} accepted on a ${step.type} step`);
  }
}

console.log("\nWait step tests");

assert(parsePipeline(JSON.stringify([{ id: "w", type: "wait" }])).success === true, "top-level wait step accepted");
assert(parsePipeline(JSON.stringify([{
  id: "l1", type: "loop", max: 1, outputEscapeCondition: { c1: "x" },
  children: [{ id: "c1", type: "prompt", path: "a.md", async: true }, { id: "w", type: "wait" }]
}])).success === true, "wait step accepted in a loop");
for (const [extra, field] of [[{ async: true }, "async"], [{ async: false }, "async"], [{ input: "{x:output}" }, "input"], [{ path: "a.md" }, "path"]] as Array<[any, string]>) {
  result = parsePipeline(JSON.stringify([{ id: "w", type: "wait", ...extra }]));
  assert(result.success === false && result.error!.includes(`Wait step "w": only id and type are allowed, found ${field}`), `top-level wait step with ${field} rejected`);
}
result = parsePipeline(JSON.stringify([{
  id: "l1", type: "loop", max: 1, outputEscapeCondition: { c1: "x" },
  children: [{ id: "c1", type: "prompt", path: "a.md" }, { id: "w", type: "wait", async: true }]
}]));
assert(result.success === false && result.error!.includes('Wait step "w" in loop "l1": only id and type are allowed, found async'), "async wait step in a loop rejected");
result = parsePipeline(JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [
    { id: "a", type: "prompt", path: "a.md", async: true },
    {
      id: "inner", type: "loop", max: 5, outputEscapeCondition: { "c1": "[DONE]" }, summary: {}, async: true,
      children: [{ id: "c1", type: "prompt", path: "a.md", async: true }]
    },
  ]
}]));
assert(result.success === true, "async accepted on a nested loop and its children");
result = parsePipeline(JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "c1": "[DONE]" },
    children: [{ id: "c1", type: "prompt", path: "a.md", async: "yes" }]
  }]
}]));
assert(result.success === false && result.error!.includes('Step "c1" in loop "inner": async must be a boolean'), "nested loop child non-boolean async rejected");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
