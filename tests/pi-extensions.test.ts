// Tests that step types are loaded from the extensions that pi knows, and left out when they are disabled there.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { defaultPluginLocations, loadExecutorPlugins } from "../executor/loader.js";
import { getExecutor } from "../executor/registry.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-pi-extensions-")));
const project = path.join(root, "project");
const home = path.join(root, "home");
const agent = path.join(home, ".pi", "agent");
const npm = path.join(agent, "npm", "node_modules");
const originalHome = process.env.HOME;
process.env.HOME = home;

function write(file: string, tag: string, type = "shout"): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `export const executor = { type: "${type}", tag: "${tag}", execute: async () => ({}) };\n`);
  return file;
}

function manifest(dir: string, name: string, extensions?: string[]): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, type: "module", ...(extensions && { pi: { extensions } }) }));
}

const known = (file: string, baseDir?: string, { enabled = true, scope = "user", source = baseDir ? "npm:x" : "local" } = {}) =>
  ({ path: file, enabled, metadata: { source, scope, baseDir } });
const auto = (file: string, enabled = true, scope = "user") => known(file, agent, { enabled, scope, source: "auto" });

async function load(...extensions: any[]) {
  (globalThis as any).__piExtensions = extensions;
  const result = await loadExecutorPlugins(defaultPluginLocations(project));
  return { ...result, tag: (getExecutor("shout") as any)?.tag };
}

try {
  console.log("packages and paths in pi's settings");
  const git = path.join(agent, "git", "github.com", "me", "pi-pipeliner-shout");
  const gitFile = write(path.join(git, "index.mjs"), "git");
  assert((await load(known(gitFile, git))).tag === "git", "package from git");
  const folder = path.join(path.dirname(git), "pi-pipeliner-folder");
  assert((await load(known(write(path.join(folder, "extensions", "shout.mjs"), "extensions folder"), folder))).tag === "extensions folder", "package without a manifest, file in its extensions folder");

  const local = path.join(root, "dev", "my-plugin");
  const localFile = write(path.join(local, "index.mjs"), "local folder");
  manifest(local, "pi-pipeliner-shout", ["./index.mjs"]);
  assert((await load(known(localFile, local))).tag === "local folder", "local package, found by the name in package.json");
  assert((await load(known(localFile))).tag === "local folder", "path under extensions in the settings");
  manifest(local, "@me/pi-pipeliner-shout");
  assert((await load(known(local, local))).tag === "local folder", "local folder without a manifest, scoped name");
  const empty = path.join(root, "dev", "pipeliner-empty");
  fs.mkdirSync(empty);
  assert((await load(known(empty, empty))).warnings.length === 1, "local folder without a usable file: warning");

  const src = path.join(npm, "pi-pipeliner-shout");
  const srcFile = write(path.join(src, "src", "index.mjs"), "src");
  manifest(src, "pi-pipeliner-shout", ["./src/index.mjs"]);
  assert((await load(known(srcFile, src))).tag === "src", "file named in pi.extensions");
  assert((await load(known(srcFile))).tag === "src", "the same as a path in the settings");
  assert((await load(known(srcFile, src, { scope: "project" }))).loaded[0]?.source === "local", "package of the project");

  const second = write(path.join(src, "src", "second.mjs"), "second", "second");
  const plain = path.join(src, "src", "plain.mjs");
  fs.writeFileSync(plain, "export default function () {}\n");
  const several = await load(known(srcFile, src), known(second, src), known(plain, src));
  assert(several.loaded.length === 2 && several.warnings.length === 0, "package with two step types and an extension without one: no warning");
  assert((await load(known(plain, src))).warnings.length === 1, "package without a step type: warning");

  const foreign = write(path.join(root, "dev", "other", "index.mjs"), "foreign");
  assert((await load(known(foreign, path.dirname(foreign)))).loaded.length === 0, "package with another name is not loaded");

  console.log("\ndisabled in pi");
  assert((await load(known(srcFile, src, { enabled: false }))).loaded.length === 0, "package");
  const rootFile = write(path.join(src, "index.mjs"), "root");
  assert((await load(known(rootFile, src, { enabled: false }))).loaded.length === 0, "package with an index file");
  assert((await load(known(srcFile, src, { enabled: false }))).loaded.length === 0, "package with an index file that pi does not list");
  assert((await load(known(rootFile, src, { enabled: false }), known(second, src))).loaded.length === 0, "only the index file of a package");
  assert((await load()).loaded.length === 0, "package that is not in the settings any more");
  manifest(src, "pi-pipeliner-shout", []);
  assert((await load()).tag === "root", "npm package with an empty pi.extensions is loaded, because pi does not list it");
  fs.writeFileSync(path.join(src, "package.json"), "null");
  assert((await load()).tag === "root", "npm package with an unusable package.json is loaded");
  process.env.PI_CODING_AGENT_DIR = path.relative(process.cwd(), agent);
  assert((await load(known(second, src))).loaded.length === 1, "npm package in a relative agent folder is loaded once");
  delete process.env.PI_CODING_AGENT_DIR;
  fs.rmSync(src, { recursive: true });

  const agentFile = write(path.join(agent, "extensions", "pipeliner-shout", "index.mjs"), "agent");
  const projectFile = write(path.join(project, ".pi", "extensions", "pipeliner-shout", "index.mjs"), "project");
  assert((await load(auto(agentFile, false), auto(projectFile, false, "project"))).loaded.length === 0, "extension folders");
  assert((await load(auto(path.join(agent, "extensions", "pipeliner-shout-two", "index.ts"), false), auto(projectFile, false, "project"))).tag === "agent", "another extension whose name starts the same");
  process.env.PI_CODING_AGENT_DIR = path.relative(process.cwd(), agent);
  assert((await load(auto(agentFile, false), auto(projectFile, false, "project"))).loaded.length === 0, "extension folder in a relative agent folder");
  delete process.env.PI_CODING_AGENT_DIR;

  console.log("\norder");
  fs.symlinkSync(path.join(root, "gone"), path.join(agent, "extensions", "pipeliner-gone"));
  assert((await load(auto(agentFile), auto(projectFile, false, "project"))).loaded.length === 1, "~/.pi/agent/extensions, loaded once");
  assert((await load(auto(agentFile), known(gitFile, git), auto(projectFile, false, "project"))).tag === "agent", "wins over a package");
  write(path.join(home, ".pi", "extensions", "pipeliner-shout", "index.mjs"), "home");
  assert((await load(auto(agentFile), auto(projectFile, false, "project"))).tag === "home", "~/.pi/extensions wins over it");
  assert((await load(auto(agentFile), auto(projectFile, true, "project"))).tag === "project", "the project wins over both");
  assert((await load()).tag === "project", "folders that pi does not list are loaded");

  console.log("\nwhile pi lists its extensions");
  let during: unknown;
  const result = await loadExecutorPlugins(defaultPluginLocations(project), async () => {
    during = getExecutor("shout");
    throw new Error("no list");
  });
  assert(during !== undefined, "a running pipeline still finds its step types");
  assert(result.warnings.some((w) => w.includes("no list")) && getExecutor("shout") !== undefined, "an error gives a warning and the folders are still loaded");
} finally {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
