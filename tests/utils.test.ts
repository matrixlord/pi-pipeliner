import * as fs from "fs";
import { findPipelineFile, formatDuration } from "../utils.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("findPipelineFile tests");

const tmpRoot = fs.mkdtempSync(`${process.env.TEMP || "/tmp"}/pipeliner-utils-test-`);
const origHome = process.env.HOME;

try {
  // Test 1: Project-level pipeline found first
  const projDir = `${tmpRoot}/project`;
  fs.mkdirSync(`${projDir}/.pi/pipelines`, { recursive: true });
  fs.writeFileSync(`${projDir}/.pi/pipelines/test.json`, "{}");

  const result = findPipelineFile("test", projDir);
  assert(result.path === "test.json" && result.fullPath.startsWith(projDir), "project-level pipeline found at correct path");
  assert(Array.isArray(result.searchLocations) && result.searchLocations.length > 0, "searchLocations array is non-empty for project-level match");

  // Test 2: Home-level fallback when no project-level file
  const noProjectDir = `${tmpRoot}/no-project`;
  fs.mkdirSync(noProjectDir, { recursive: true });
  const fakeHome = `${tmpRoot}/home`;
  fs.mkdirSync(`${fakeHome}/.pi/pipelines`, { recursive: true });
  fs.writeFileSync(`${fakeHome}/.pi/pipelines/home_pipe.json`, "{}");
  process.env.HOME = fakeHome;

  try {
    const homeResult = findPipelineFile("home_pipe", noProjectDir);
    assert(homeResult.path === "home_pipe.json", "home-level pipeline found by name");
    assert(homeResult.fullPath.startsWith(fakeHome), "home-level pipeline path is under fake HOME");
  } finally {
    process.env.HOME = origHome;
  }

  // Test 3: Extension-level fallback when no project or home file
  // simple_test.json exists at {extension}/pipelines/simple_test.json
  const noProjectDir2 = `${tmpRoot}/no-project-2`;
  fs.mkdirSync(noProjectDir2, { recursive: true });
  const emptyHome = `${tmpRoot}/empty-home`;
  fs.mkdirSync(emptyHome, { recursive: true });
  process.env.HOME = emptyHome;

  try {
    const extResult = findPipelineFile("simple_test", noProjectDir2);
    assert(extResult.path === "simple_test.json", "extension-level pipeline found by name");
    assert(extResult.fullPath.includes("pipeliner/pipelines"), "extension-level pipeline path is from pipeliner extension folder");
  } finally {
    process.env.HOME = origHome;
  }

  // Test 4: Project-level takes priority over home-level when both exist
  const projWithHomeDir = `${tmpRoot}/proj-home-priority`;
  fs.mkdirSync(`${projWithHomeDir}/.pi/pipelines`, { recursive: true });
  fs.writeFileSync(`${projWithHomeDir}/.pi/pipelines/priority_pipe.json`, "{}");
  const priorityHome = `${tmpRoot}/priority-home`;
  fs.mkdirSync(`${priorityHome}/.pi/pipelines`, { recursive: true });
  fs.writeFileSync(`${priorityHome}/.pi/pipelines/priority_pipe.json`, "{}");
  process.env.HOME = priorityHome;

  try {
    const priorityResult = findPipelineFile("priority_pipe", projWithHomeDir);
    assert(priorityResult.fullPath.startsWith(projWithHomeDir), "project-level takes priority over home-level");
  } finally {
    process.env.HOME = origHome;
  }

  // Test 5: Throws Error when pipeline not found in any location
  const noPipelineDir = `${tmpRoot}/no-pipeline`;
  fs.mkdirSync(noPipelineDir, { recursive: true });
  const isolatedHome = `${tmpRoot}/isolated-home`;
  fs.mkdirSync(isolatedHome, { recursive: true });
  process.env.HOME = isolatedHome;

  let threw = false;
  try {
    findPipelineFile("zzz_definitely_does_not_exist", noPipelineDir);
  } catch (e) {
    if (e instanceof Error && e.message.length > 0) threw = true;
  } finally {
    process.env.HOME = origHome;
  }
  assert(threw === true, "throws Error when pipeline not found in any location");

} finally {
  process.env.HOME = origHome;
  try { fs.rmSync(tmpRoot, { recursive: true }); } catch (e) {}
}

console.log("\nformatDuration tests");

const durations: [number, string][] = [
  [0, "0s"],
  [499, "0s"],
  [500, "1s"],
  [59499, "59s"],
  [59500, "1m 0s"],
  [1981670, "33m 2s"],
  [3599500, "1h 0s"],
  [3605000, "1h 5s"],
  [7384000, "2h 3m 4s"],
  [90061000, "25h 1m 1s"],
];
for (const [ms, expected] of durations) {
  assert(formatDuration(ms) === expected, `formatDuration(${ms}) is "${expected}"`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
