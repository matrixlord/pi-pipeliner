// Tests that a pi with another config folder name uses that folder instead of .pi.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

(globalThis as any).__piConfigDir = ".acme";
const { findPipelineFile } = await import("../utils.js");
const { resolvePromptPath, resolveScriptPath } = await import("../pipeline/helpers.js");
const { defaultPluginLocations } = await import("../executor/loader.js");
const { saveRunState } = await import("../executor/run-state.js");
const { initDebugLogger, resetDebugLogger, getLogPath } = await import("../debug-logger.js");
const { isProjectTrusted } = await import("../project-trust.js");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-config-folder-")));
const home = path.join(root, "home");
const project = path.join(root, "project");
const pipelineFile = path.join(project, "elsewhere", "p.json");
const originalHome = process.env.HOME;
const originalCwd = process.cwd();
fs.mkdirSync(project);
process.env.HOME = home;
process.chdir(project);

const lookups: Array<[string, string, () => string]> = [
  ["pipelines", "a.json", () => findPipelineFile("a", project).fullPath],
  ["prompts", "a.md", () => resolvePromptPath("a.md", pipelineFile)],
  ["scripts", "a.sh", () => resolveScriptPath("a.sh", pipelineFile)],
];

try {
  let message = "";
  try { findPipelineFile("a", project); } catch (err) { message = (err as Error).message; }
  assert(message.includes("{cwd}/.acme/pipelines/, ~/.acme/pipelines/"), "searched folders in the error message");

  for (const [folder, name, find] of lookups) {
    for (const base of [home, project]) {
      const file = path.join(base, ".acme", folder, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
      assert(find() === file, `${folder} found in the ${path.basename(base)} folder`);
    }
  }

  const locations = defaultPluginLocations(project);
  assert(locations.global === path.join(home, ".acme", "extensions") && locations.agent === path.join(home, ".acme", "agent", "extensions"), "global extension folders");
  assert(locations.local === path.join(project, ".acme", "extensions") && locations.localNpm === path.join(project, ".acme", "npm", "node_modules"), "project extension folders");

  saveRunState([{ id: "a", type: "prompt", persistOnFailure: true } as any], pipelineFile, "", { "a:output": "kept" });
  assert(fs.existsSync(path.join(project, ".acme", "state", "p.json")), "saved outputs");

  initDebugLogger(pipelineFile);
  assert(path.dirname(getLogPath()!) === path.join(project, ".acme", "logs"), "debug log");
  resetDebugLogger();

  (globalThis as any).__piTrust = { dir: project, asked: false };
  assert(!isProjectTrusted({ cwd: project, isProjectTrusted: () => true }, project), "a project with files there needs trust");
} finally {
  process.env.HOME = originalHome;
  process.chdir(originalCwd);
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
