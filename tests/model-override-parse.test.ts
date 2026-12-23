import { parsePipeline } from "../pipeline/parser.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("prompt step model field: parse-time validation");

// Absent model field: optional, still parses
const noModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md" }]);
let result = parsePipeline(noModel);
assert(result.success === true, "prompt without model field still parses");

// Valid provider/id form
const validModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "anthropic/claude-sonnet-5" }]);
result = parsePipeline(validModel);
assert(result.success === true, "prompt with valid provider/model-id form parses");

// Model id containing extra slashes (e.g. OpenRouter-style ids): only the first slash is the separator
const slashyModelId = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "openrouter/anthropic/claude-3-opus" }]);
result = parsePipeline(slashyModelId);
assert(result.success === true, "model id containing additional slashes after the provider is accepted");

// Empty string
const emptyModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "" }]);
result = parsePipeline(emptyModel);
assert(result.success === false && result.error!.includes("non-empty string"), "empty model string rejected");

// Whitespace-only string
const whitespaceModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "   " }]);
result = parsePipeline(whitespaceModel);
assert(result.success === false && result.error!.includes("non-empty string"), "whitespace-only model string rejected");

// Non-string value
const numericModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: 42 }]);
result = parsePipeline(numericModel);
assert(result.success === false && result.error!.includes("non-empty string"), "non-string model value rejected");

// Missing slash: not "provider/id" form
const noSlashModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "claude-sonnet-5" }]);
result = parsePipeline(noSlashModel);
assert(result.success === false && result.error!.includes("provider/model-id"), "model string without a slash rejected");

// Leading slash: empty provider
const leadingSlashModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "/claude-sonnet-5" }]);
result = parsePipeline(leadingSlashModel);
assert(result.success === false && result.error!.includes("provider/model-id"), "model string with empty provider rejected");

// Trailing slash: empty model id
const trailingSlashModel = JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model: "anthropic/" }]);
result = parsePipeline(trailingSlashModel);
assert(result.success === false && result.error!.includes("provider/model-id"), "model string with empty model id rejected");

console.log("\nloop child prompt step model field: parse-time validation");

// Valid model on loop child
const loopChildValidModel = JSON.stringify([{
  id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md", model: "anthropic/claude-sonnet-5" }],
}]);
result = parsePipeline(loopChildValidModel);
assert(result.success === true, "loop child: valid provider/model-id form parses");

// Empty model on loop child
const loopChildEmptyModel = JSON.stringify([{
  id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md", model: "" }],
}]);
result = parsePipeline(loopChildEmptyModel);
assert(result.success === false && result.error!.includes("non-empty string"), "loop child: empty model string rejected");

// Missing slash on loop child
const loopChildNoSlashModel = JSON.stringify([{
  id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md", model: "gpt-4o" }],
}]);
result = parsePipeline(loopChildNoSlashModel);
assert(result.success === false && result.error!.includes("provider/model-id"), "loop child: model string without a slash rejected");

// Nested loop (loop inside loop): model field validated recursively via validateLoopChildren
const nestedLoopBadModel = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "child1": "[DONE]" },
    children: [{ id: "child1", type: "prompt", path: "test.md", model: "no-slash-here" }],
  }],
}]);
result = parsePipeline(nestedLoopBadModel);
assert(result.success === false && result.error!.includes("provider/model-id"), "nested loop child: invalid model rejected");

const nestedLoopGoodModel = JSON.stringify([{
  id: "outer", type: "loop", max: 3, outputEscapeCondition: { "inner": "[STOP]" },
  children: [{
    id: "inner", type: "loop", max: 5, outputEscapeCondition: { "child1": "[DONE]" }, summary: {},
    children: [{ id: "child1", type: "prompt", path: "test.md", model: "anthropic/claude-opus-4-5" }],
  }],
}]);
result = parsePipeline(nestedLoopGoodModel);
assert(result.success === true, "nested loop child: valid model accepted");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
