import { parsePipeline } from "../pipeline/parser.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("prompt step effort field: parse-time validation");

// Absent effort field: optional, still parses
let result = parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "test.md" }]));
assert(result.success === true, "prompt without effort field still parses");

for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
  result = parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", effort: level }]));
  assert(result.success === true, `effort "${level}" accepted`);
}

result = parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", effort: "huge" }]));
assert(result.success === false && result.error!.includes("effort must be one of"), "unknown effort level rejected");

result = parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", effort: "" }]));
assert(result.success === false && result.error!.includes("effort must be one of"), "empty effort string rejected");

result = parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", effort: 42 }]));
assert(result.success === false && result.error!.includes("effort must be one of"), "non-string effort value rejected");

console.log("\nprompt step with model and effort");

const withModel = (model: any, effort: any) => parsePipeline(JSON.stringify([{ id: "p1", type: "prompt", path: "test.md", model, effort }]));
assert(withModel("x/y", "high").success === true, "valid model and effort accepted");
result = withModel("x/y", "hgih");
assert(result.success === false && result.error!.includes("effort must be one of"), "unknown effort rejected next to a valid model");
result = withModel("y", "high");
assert(result.success === false && result.error!.includes('model must be in "provider/model-id" form'), "invalid model rejected next to a valid effort");

console.log("\nloop child prompt step effort field: parse-time validation");

result = parsePipeline(JSON.stringify([{
  id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md", effort: "high" }],
}]));
assert(result.success === true, "loop child: valid effort accepted");

result = parsePipeline(JSON.stringify([{
  id: "l1", type: "loop", max: 2, outputEscapeCondition: { "c1": "[DONE]" },
  children: [{ id: "c1", type: "prompt", path: "a.md", effort: "huge" }],
}]));
assert(result.success === false && result.error!.includes("effort must be one of"), "loop child: unknown effort rejected");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);