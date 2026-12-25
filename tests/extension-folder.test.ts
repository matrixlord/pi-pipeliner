import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { register } from "node:module";
import { fileURLToPath } from "url";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const source = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-extension-folder-")));
const extension = path.join(root, "my extension");
const project = path.join(root, "project");
const home = path.join(root, "home");
const write = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
  return file;
};

fs.mkdirSync(project);
for (const entry of ["utils.ts", "debug-logger.ts", "event-log.ts", "pipeline", "executor", "tests/mocks"]) {
  fs.cpSync(path.join(source, entry), path.join(extension, entry), { recursive: true });
}
register(path.join(extension, "tests", "mocks", "hooks.mjs"), import.meta.url);
const { findPipelineFile } = await import(path.join(extension, "utils.ts"));
const { resolvePromptPath, resolveScriptPath } = await import(path.join(extension, "pipeline", "helpers.ts"));
const { findPromptFile } = await import(path.join(extension, "executor", "prompt.ts"));

const originalHome = process.env.HOME;
const originalCwd = process.cwd();
process.env.HOME = home;
process.chdir(project);

const lookups: Array<[string, string, (name: string) => string]> = [
  ["pipelines", "a.json", () => findPipelineFile("a", project).fullPath],
  ["prompts", "a.md", (name) => resolvePromptPath(name, path.join(root, "elsewhere", "p.json"))],
  ["prompts", "b.md", (name) => findPromptFile(name, "")],
  ["scripts", "a.sh", (name) => resolveScriptPath(name, path.join(root, "elsewhere", "p.json"))],
];

try {
  console.log("files are searched in the project, then the home, then the extension folder");
  for (const [folder, name, find] of lookups) {
    const inExtension = write(path.join(extension, folder, name));
    assert(find(name) === inExtension, `${folder}: ${name} found in the extension folder`);
    if (folder === "pipelines") assert(findPipelineFile("a", project).path === "a.json", "pipelines: file name returned for a pipeline in the extension folder");
    const inHome = write(path.join(home, ".pi", folder, name));
    assert(find(name) === inHome, `${folder}: ${name} in the home folder comes before the extension folder`);
    const inProject = write(path.join(project, ".pi", folder, name));
    assert(find(name) === inProject, `${folder}: ${name} in the project folder comes before the home folder`);
  }
} finally {
  process.env.HOME = originalHome;
  process.chdir(originalCwd);
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
