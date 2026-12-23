import { extractVariables } from "../pipeline/parser.js";
import * as assertModule from "assert";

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

console.log("extractVariables tests");

const emptyString = extractVariables("");
assert(emptyString.length === 0, "empty string returns no variables");

const undefinedInput = extractVariables(undefined as any);
assert(Array.isArray(undefinedInput) && undefinedInput.length === 0, "undefined input returns empty array");

const plainText = extractVariables("hello world");
assert(plainText.length === 0, "plain text with no braces returns no variables");

const singleVar = extractVariables("{step:output}");
assert(singleVar.length === 1 && singleVar[0].id === "step" && singleVar[0].type === "output", "single variable parsed correctly");

const multipleVars = extractVariables("{a:x}{b:y}{c:z}");
assert(multipleVars.length === 3, "multiple variables all extracted");
if (multipleVars.length >= 2) {
  assert(multipleVars[0].id === "a" && multipleVars[1].id === "b", "variable order preserved");
}

const varWithNewline = extractVariables("{step:output}{new:line}{other:path}");
assert(varWithNewline.length === 3, "{new:line} is extracted as a variable with id=new type=line");
if (varWithNewline.length >= 2) {
  assert(varWithNewline[0].type === "output", "first var has correct type output");
  assert(varWithNewline[1].id === "new" && varWithNewline[1].type === "line", "second var is {new:line}");
}

const noColonVars = extractVariables("foo bar baz");
assert(noColonVars.length === 0, "plain text without braces returns empty array");

console.log("\nresolveVariablesInString tests (inline implementation matching prompt.ts)");

function resolveVariablesInStringTest(str: string, variables: Record<string, string>, agentsMdContent?: string): string {
  let result = str;
  const matches = str.match(/\{([^}]+)\}/g);
  if (!matches) return result;
  const allVars: Record<string, string> = { ...variables };
  for (const match of matches) {
    if (!match.includes(":")) continue;
    const inner = match.slice(1, -1);
    const parts = inner.split(":");
    if (parts.length >= 2) {
      const type = parts[parts.length - 1];
      const id = parts.slice(0, -1).join(":");
      const key = `${id}:${type}`;
      if (id === "new" && type === "line") {
        result = result.replace(match, "\n");
        continue;
      }
      if (id === "agents_md" && type === "prompt") {
        result = result.replace(match, () => agentsMdContent || "");
        continue;
      }
      if (id === "user" && type === "prompt") {
        const raw = allVars["user:prompt"] ?? "";
        result = result.replace(match, () => `# Original user prompt\n${raw}`);
        continue;
      }
      if (key in allVars) {
        result = result.replace(match, () => allVars[key]);
      } else if (type === "output" && `${id}:output` in allVars) {
        result = result.replace(match, "");
      } else {
        result = result.replace(match, "");
      }
    }
  }
  return result;
}

const simpleReplace = resolveVariablesInStringTest("hello {user:prompt}", { "user:prompt": "world" });
assert(simpleReplace === "hello # Original user prompt\nworld", "{user:prompt} expands to labelled block");

const noMatchVar = resolveVariablesInStringTest("static text", {});
assert(noMatchVar === "static text", "text without variables unchanged");

const unknownVarResolvesEmpty = resolveVariablesInStringTest("{missing:output}", {});
assert(unknownVarResolvesEmpty === "", "unresolved variable resolves to empty string");

const missingOutputNotYetAvailable = resolveVariablesInStringTest("result={future:output}done", { "user:prompt": "hi" });
assert(missingOutputNotYetAvailable === "result=done", "step output not yet available resolves to empty for that id:type key but keeps type=output path");

const agentsMdSpecial = resolveVariablesInStringTest("{agents_md:prompt}", {}, "# AGENTS.md content here");
assert(agentsMdSpecial === "# AGENTS.md content here", "{agents_md:prompt} resolves to agent md content when provided");

const agentsMdEmptyWhenNotProvided = resolveVariablesInStringTest("{agents_md:prompt}", {});
assert(agentsMdEmptyWhenNotProvided === "", "unprovided agents_md resolves to empty string");

const multipleReplacements = resolveVariablesInStringTest("a={x:y} b={z:w}", { "x:y": "one", "z:w": "two" });
assert(multipleReplacements === "a=one b=two", "multiple variables all replaced correctly");

const newLineInBraces = resolveVariablesInStringTest("hello {step:output}{new:line}", { "step:output": "world" });
assert(newLineInBraces === "hello world\n", "{new:line} is replaced with a newline character");

const emptyStringInput = resolveVariablesInStringTest("", {});
assert(emptyStringInput === "", "empty string input returns empty output");

// Multi-segment variable references (scoped paths)
console.log("\nmulti-segment variable reference tests");

const scopedChildOutput = resolveVariablesInStringTest("{loop1:child1:output}", { "loop1:child1:output": "child result" });
assert(scopedChildOutput === "child result", "{loop1:child1:output} resolves to correct value from variables map with key loop1:child1:output");

const deepScopedOutput = resolveVariablesInStringTest("{a:b:c:output}", { "a:b:c:output": "deep result" });
assert(deepScopedOutput === "deep result", "{a:b:c:output} resolves correctly from variables map with key a:b:c:output");

const scopedMixedText = resolveVariablesInStringTest("prefix {loop1:child1:output} suffix", { "loop1:child1:output": "VALUE" });
assert(scopedMixedText === "prefix VALUE suffix", "multi-segment variable replacement works in context");

const scopedUnresolved = resolveVariablesInStringTest("{loop1:missing:output}", {});
assert(scopedUnresolved === "", "unresolved multi-segment variable resolves to empty string");

// {user:prompt} labelled block
console.log("\n{user:prompt} labelled block tests");

const userPromptBasic = resolveVariablesInStringTest("{user:prompt}", { "user:prompt": "do this there" });
assert(userPromptBasic === "# Original user prompt\ndo this there", "{user:prompt} wraps value in labelled block");

const userPromptInContext = resolveVariablesInStringTest("Context:\n{user:prompt}\nEnd", { "user:prompt": "build a login form" });
assert(userPromptInContext === "Context:\n# Original user prompt\nbuild a login form\nEnd", "{user:prompt} labelled block works in surrounding text");

const userPromptEmpty = resolveVariablesInStringTest("{user:prompt}", { "user:prompt": "" });
assert(userPromptEmpty === "# Original user prompt\n", "{user:prompt} with empty value still emits the header");

const userPromptMissing = resolveVariablesInStringTest("{user:prompt}", {});
assert(userPromptMissing === "# Original user prompt\n", "{user:prompt} with no variable set still emits the header with empty body");

const userPromptMultiline = resolveVariablesInStringTest("{user:prompt}", { "user:prompt": "line one\nline two" });
assert(userPromptMultiline === "# Original user prompt\nline one\nline two", "{user:prompt} preserves multiline prompt content");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
