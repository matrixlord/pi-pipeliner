// Tests that the home folder is found without HOME and that absolute paths follow the platform, as on Windows.

import * as fs from "fs";
import os from "os";
import path from "path";
import { syncBuiltinESMExports } from "node:module";
import { findPipelineFile } from "../utils.js";
import { resolvePromptPath, resolveScriptPath } from "../pipeline/helpers.js";
import { defaultPluginLocations } from "../executor/loader.js";
import { initDebugLogger, resetDebugLogger, getLogPath } from "../debug-logger.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const attempt = (fn: () => string | null) => {
  try { return fn(); } catch (err) { return `thrown: ${(err as Error).message}`; }
};

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-home-folder-")));
const home = path.join(root, "home");
const project = path.join(root, "project");
const pipelineFile = path.join(root, "elsewhere", "p.json");
const write = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
  return file;
};
const pipeline = write(path.join(home, ".pi", "pipelines", "a.json"));
const prompt = write(path.join(home, ".pi", "prompts", "a.md"));
const script = write(path.join(home, ".pi", "scripts", "a.sh"));
write(path.join(project, ".pi", "logs"));

const originalCwd = process.cwd();
const originalHome = process.env.HOME;
const { homedir } = os;
const { isAbsolute } = path;
process.chdir(project);

function checkHome(): void {
  assert(attempt(() => findPipelineFile("a", project).fullPath) === pipeline, "pipeline found");
  assert(resolvePromptPath("a.md", pipelineFile) === prompt, "prompt found");
  assert(resolveScriptPath("a.sh", pipelineFile) === script, "script found");
  assert(defaultPluginLocations(project).global === path.join(home, ".pi", "extensions"), "extensions folder found");
  resetDebugLogger();
  initDebugLogger(path.join(project, "p.json"));
  assert(getLogPath() === path.join(home, ".pi", "agent", "pipeliner-debug.log"), "log written there when the log folder cannot be used");
  resetDebugLogger();
}

try {
  console.log("home folder from HOME");
  process.env.HOME = home;
  checkHome();

  console.log("\nhome folder from the system when HOME is not set");
  delete process.env.HOME;
  os.homedir = () => home;
  syncBuiltinESMExports();
  checkHome();

  console.log("\nabsolute paths");
  const windowsPath = "C:\\Users\\x\\p.md";
  for (const [name, resolve] of [["prompt", resolvePromptPath], ["script", resolveScriptPath]] as const) {
    assert(resolve("/x/p.md", pipelineFile) === "/x/p.md", `${name}: a path that starts with / is kept`);
    path.isAbsolute = path.win32.isAbsolute;
    syncBuiltinESMExports();
    assert(resolve(windowsPath, pipelineFile) === windowsPath, `${name}: a path with a drive letter is kept under Windows path rules`);
    path.isAbsolute = isAbsolute;
    syncBuiltinESMExports();
    assert(resolve(windowsPath, pipelineFile) !== windowsPath, `${name}: the same text is a relative path elsewhere`);
  }
} finally {
  os.homedir = homedir;
  path.isAbsolute = isAbsolute;
  syncBuiltinESMExports();
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  process.chdir(originalCwd);
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
