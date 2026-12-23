import { buildSummaryPrompt } from "../executor/loop-summary-utils.js";
import * as fs from "fs";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("buildSummaryPrompt tests");

// Basic built-in prompt — no previous summary, one child
const prompt1 = buildSummaryPrompt(
  [{ id: "developer", output: "Fixed the null check in auth.ts", inputSkipped: false }],
  "",
  1,
  300
);
assert(prompt1.includes("You are a summarization assistant"), "built-in preamble included when no custom path");
assert(!prompt1.includes("## Running Summary (previous iterations)"), "no previous summary block when prevSummary is empty");
assert(prompt1.includes("## Iteration 1 — Step Outputs"), "iteration section present");
assert(prompt1.includes("### developer"), "child id as heading");
assert(prompt1.includes("Fixed the null check in auth.ts"), "child output included");
assert(prompt1.includes("at most 300 words"), "word limit instruction included");
assert(prompt1.includes("Output only the merged summary"), "instructions included");

// With previous summary — previous summary block is included
const prompt2 = buildSummaryPrompt(
  [{ id: "developer", output: "Added input validation", inputSkipped: false }],
  "Previous work: fixed null check.",
  1,
  300
);
assert(prompt2.includes("## Running Summary (previous iterations)"), "previous summary block header present");
assert(prompt2.includes("Previous work: fixed null check."), "previous summary content included");

// No previous summary — block omitted
const prompt3 = buildSummaryPrompt(
  [{ id: "reviewer", output: "Code looks good", inputSkipped: false }],
  "",
  1,
  100
);
assert(!prompt3.includes("## Running Summary"), "previous summary block omitted when empty");
assert(prompt3.includes("at most 100 words"), "custom word limit in instructions");

// Input-skipped child shows skipped marker
const prompt4 = buildSummaryPrompt(
  [
    { id: "developer", output: "Did some work", inputSkipped: false },
    { id: "reviewer", output: "", inputSkipped: true },
  ],
  "",
  1,
  300
);
assert(prompt4.includes("(skipped — inputEscapeCondition matched)"), "inputSkipped child shows skipped marker");
assert(prompt4.includes("### reviewer"), "inputSkipped child heading still present");
assert(prompt4.includes("Did some work"), "non-skipped child output still present");

// Empty child output — heading present, body blank
const prompt5 = buildSummaryPrompt(
  [{ id: "bash_step", output: "", inputSkipped: false }],
  "",
  1,
  300
);
assert(prompt5.includes("### bash_step"), "empty-output child heading present");

// Custom preamble path replaces built-in preamble
try {
  const tmpPath = `/tmp/test_summary_preamble_${Date.now()}.md`;
  fs.writeFileSync(tmpPath, "# Custom preamble content\nFocus on security issues only.");
  const prompt6 = buildSummaryPrompt(
    [{ id: "dev", output: "Fixed XSS", inputSkipped: false }],
    "",
    1,
    300,
    tmpPath
  );
  assert(!prompt6.includes("You are a summarization assistant"), "built-in preamble absent when custom path used");
  assert(prompt6.includes("Custom preamble content"), "custom preamble content included");
  assert(prompt6.includes("## Iteration 1 — Step Outputs"), "structured block still appended after custom preamble");
  assert(prompt6.includes("Fixed XSS"), "child output still included with custom preamble");
  fs.unlinkSync(tmpPath);
} catch (e) {
  console.error("  ERROR in custom preamble test:", e);
  failed++;
}

// Custom preamble with previous summary — both present
try {
  const tmpPath2 = `/tmp/test_summary_preamble2_${Date.now()}.md`;
  fs.writeFileSync(tmpPath2, "Focus on performance.");
  const prompt7 = buildSummaryPrompt(
    [{ id: "dev", output: "Optimised query", inputSkipped: false }],
    "Prior: reduced DB calls.",
    1,
    200,
    tmpPath2
  );
  assert(prompt7.includes("Focus on performance."), "custom preamble present");
  assert(prompt7.includes("## Running Summary (previous iterations)"), "previous summary block present with custom preamble");
  assert(prompt7.includes("Prior: reduced DB calls."), "previous summary content with custom preamble");
  fs.unlinkSync(tmpPath2);
} catch (e) {
  console.error("  ERROR in custom preamble + summary test:", e);
  failed++;
}

// Custom preamble with frontmatter — frontmatter is stripped, body only used
try {
  const tmpPath3 = `/tmp/test_summary_fm_${Date.now()}.md`;
  fs.writeFileSync(tmpPath3, "---\nname: Summarizer\ndescription: A summarizer\nmodel: default_model\n---\n\nYou are a summarizer. Focus on outcomes.");
  const prompt9 = buildSummaryPrompt(
    [{ id: "dev", output: "Refactored auth", inputSkipped: false }],
    "",
    1,
    300,
    tmpPath3
  );
  assert(!prompt9.includes("name: Summarizer"), "frontmatter name field not included in prompt");
  assert(!prompt9.includes("model: default_model"), "frontmatter model field not included in prompt");
  assert(!prompt9.includes("description: A summarizer"), "frontmatter description field not included in prompt");
  assert(prompt9.includes("You are a summarizer. Focus on outcomes."), "body content after frontmatter is included");
  assert(prompt9.includes("Refactored auth"), "child output still present with frontmatter-stripped preamble");
  fs.unlinkSync(tmpPath3);
} catch (e) {
  console.error("  ERROR in custom preamble frontmatter stripping test:", e);
  failed++;
}

// Custom preamble with frontmatter but no body — only structured blocks follow
try {
  const tmpPath4 = `/tmp/test_summary_fm_nobody_${Date.now()}.md`;
  fs.writeFileSync(tmpPath4, "---\nname: Empty Body\n---\n");
  const prompt10 = buildSummaryPrompt(
    [{ id: "step", output: "Done", inputSkipped: false }],
    "",
    1,
    300,
    tmpPath4
  );
  assert(!prompt10.includes("name: Empty Body"), "frontmatter not leaked when body is empty");
  assert(prompt10.includes("## Iteration 1 — Step Outputs"), "structured block still present when preamble body is empty");
  fs.unlinkSync(tmpPath4);
} catch (e) {
  console.error("  ERROR in empty-body frontmatter test:", e);
  failed++;
}

// Multiple children — all headings present in order
const prompt8 = buildSummaryPrompt(
  [
    { id: "planner", output: "Planned the approach", inputSkipped: false },
    { id: "developer", output: "Implemented it", inputSkipped: false },
    { id: "reviewer", output: "", inputSkipped: true },
  ],
  "",
  1,
  300
);
const plannerPos = prompt8.indexOf("### planner");
const developerPos = prompt8.indexOf("### developer");
const reviewerPos = prompt8.indexOf("### reviewer");
assert(plannerPos < developerPos && developerPos < reviewerPos, "children appear in order as headings");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
