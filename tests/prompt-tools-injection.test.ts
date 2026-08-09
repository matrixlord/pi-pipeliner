import { injectToolsContext } from "../executor/prompt.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("injectToolsContext tests");

const withFrontmatter = `---
name: My Prompt
description: Test prompt
tools:
model: default_model
---

Do something useful.`;

// Case B: non-empty tools array — replaces existing tools: line
const b1 = injectToolsContext(withFrontmatter, ["read", "grep", "find", "ls"]);
assert(b1.includes("tools: read, grep, find, ls"), "non-empty tools: line rewritten with all tool names");
assert(!b1.includes("tools: \n"), "old blank tools: line removed");
assert(b1.includes("name: My Prompt"), "other frontmatter fields preserved");
assert(b1.includes("Do something useful."), "body preserved");

// Case C: empty tools array — writes No tools allowed
const c1 = injectToolsContext(withFrontmatter, []);
assert(c1.includes("tools: No tools allowed"), "empty tools array writes No tools allowed");
assert(c1.includes("name: My Prompt"), "other frontmatter fields preserved for empty tools");
assert(c1.includes("Do something useful."), "body preserved for empty tools");

// Frontmatter with no tools: line — appended
const noToolsLine = `---
name: My Prompt
model: default_model
---

Body text.`;

const appended = injectToolsContext(noToolsLine, ["bash"]);
assert(appended.includes("tools: bash"), "tools: line appended when absent from frontmatter");
assert(appended.includes("name: My Prompt"), "other fields preserved when tools: line appended");
assert(appended.includes("Body text."), "body preserved when tools: line appended");

const appendedEmpty = injectToolsContext(noToolsLine, []);
assert(appendedEmpty.includes("tools: No tools allowed"), "No tools allowed appended when tools: absent and array is empty");

// No frontmatter at all — creates one
const noFrontmatter = "Just raw prompt content.";
const created = injectToolsContext(noFrontmatter, ["read"]);
assert(created.startsWith("---\n"), "frontmatter block created when none exists");
assert(created.includes("tools: read"), "tools line written into new frontmatter");
assert(created.includes("Just raw prompt content."), "original content preserved after new frontmatter");

const createdEmpty = injectToolsContext(noFrontmatter, []);
assert(createdEmpty.includes("tools: No tools allowed"), "No tools allowed written into new frontmatter for empty array");

// Single tool
const single = injectToolsContext(withFrontmatter, ["grep"]);
assert(single.includes("tools: grep"), "single tool written correctly");

// Malformed frontmatter (no closing ---) — returned unchanged
const malformed = "---\nname: Broken\n\nBody without closing delimiter.";
const unchanged = injectToolsContext(malformed, ["read"]);
assert(unchanged === malformed, "malformed frontmatter returned unchanged");

// CRLF normalisation — treated same as LF
const crlf = "---\r\nname: X\r\ntools: \r\n---\r\n\r\nBody.";
const crlfResult = injectToolsContext(crlf, ["ls"]);
assert(crlfResult.includes("tools: ls"), "CRLF line endings normalised before injection");
assert(crlfResult.includes("Body."), "CRLF body preserved");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
