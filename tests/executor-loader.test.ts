import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { loadExecutorPlugins, defaultPluginLocations } from "../executor/loader.js";
import { getExecutor, listExecutors, isValidExecutor } from "../executor/registry.js";
import { parsePipeline } from "../pipeline/parser.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-loader-"));
const globalDir = path.join(root, "global");
const localDir = path.join(root, "local");

function plugin(dir: string, name: string, source: string, file = "index.mjs"): string {
  const full = path.join(dir, name);
  fs.mkdirSync(full, { recursive: true });
  fs.writeFileSync(path.join(full, file), source);
  return path.join(full, file);
}

const exec = (type: string, tag: string, extra = "") =>
  `export const executor = { type: ${JSON.stringify(type)}, tag: ${JSON.stringify(tag)}, async execute() { return { output: ${JSON.stringify(tag)}, timestamp: 1 }; } ${extra} };\nexport default function () {}\n`;

console.log("built-in executors are registered by default");
{
  const types = listExecutors().map((e) => e.type).sort();
  assert(JSON.stringify(types) === JSON.stringify(["bash", "loop", "prompt", "python", "wait"]), "prompt, python, bash, loop and wait are registered");
  assert(listExecutors().every((e) => e.source === "builtin"), "all built-ins have source 'builtin'");
}

console.log("\nglobal and local plugins are loaded; non-prefixed directories are ignored");
{
  plugin(globalDir, "pipeliner-alpha", exec("alpha", "alpha-global"));
  plugin(localDir, "pipeliner-beta", exec("beta", "beta-local"));
  plugin(localDir, "other-ext", exec("ignored", "ignored"));
  const result = await loadExecutorPlugins({ global: globalDir, local: localDir });
  assert(result.warnings.length === 0, "no warnings");
  assert(result.loaded.map((l) => l.type).sort().join(",") === "alpha,beta", "alpha and beta loaded");
  assert(getExecutor("alpha") !== undefined && getExecutor("beta") !== undefined, "registered in the registry");
  assert(getExecutor("ignored") === undefined, "directory without the pipeliner- prefix not loaded");
  assert(result.loaded.find((l) => l.type === "alpha")!.source === "global" && result.loaded.find((l) => l.type === "beta")!.source === "local", "sources recorded");
}

console.log("\nlocal overrides global");
{
  plugin(globalDir, "pipeliner-shared", exec("shared", "from-global"));
  plugin(localDir, "pipeliner-shared", exec("shared", "from-local"));
  const result = await loadExecutorPlugins({ global: globalDir, local: localDir });
  assert((getExecutor("shared") as any).tag === "from-local", "local executor wins");
  const entry = result.loaded.filter((l) => l.type === "shared").pop()!;
  assert(entry.source === "local" && entry.overrides?.source === "global", "override recorded as replacing the global one");
}

console.log("\nplugins installed with npm are loaded; a plugin directory of the same scope overrides them");
{
  const globalNpm = path.join(root, "agent", "npm", "node_modules");
  const localNpm = path.join(root, "proj", "npm", "node_modules");
  plugin(globalNpm, "pi-pipeliner-gamma", exec("gamma", "gamma-npm"));
  plugin(globalNpm, "pi-pipeliner-alpha", exec("alpha", "alpha-npm"));
  plugin(globalNpm, "pi-pipeliner", exec("core", "core"));
  plugin(globalNpm, "pipeliner-other", exec("other", "other"));
  plugin(localNpm, "pi-pipeliner-delta", exec("delta", "delta-npm"));
  plugin(localNpm, "pi-pipeliner-alpha2", exec("alpha", "alpha-local-npm"));
  const both = await loadExecutorPlugins({ global: globalDir, local: localDir, globalNpm });
  assert(both.warnings.length === 0 && (getExecutor("gamma") as any).tag === "gamma-npm", "global npm plugin loaded");
  assert(both.loaded.find((l) => l.type === "gamma")!.source === "global", "npm plugin recorded as global");
  assert((getExecutor("alpha") as any).tag === "alpha-global", "plugin directory overrides the npm package");
  assert(getExecutor("core") === undefined && getExecutor("other") === undefined, "packages without the pi-pipeliner- prefix not loaded");
  await loadExecutorPlugins({ global: globalDir, local: localDir, globalNpm, localNpm });
  assert((getExecutor("delta") as any).tag === "delta-npm" && (getExecutor("alpha") as any).tag === "alpha-local-npm", "project npm plugin loaded and overrides the global one");
}

console.log("\nplugins can override a built-in type; the next load restores built-ins");
{
  plugin(localDir, "pipeliner-bash2", exec("bash", "custom-bash"));
  const result = await loadExecutorPlugins({ global: globalDir, local: localDir });
  assert((getExecutor("bash") as any).tag === "custom-bash", "bash replaced by the plugin");
  assert(result.loaded.find((l) => l.type === "bash")!.overrides?.source === "builtin", "override of the built-in recorded");
  fs.rmSync(path.join(localDir, "pipeliner-bash2"), { recursive: true });
  await loadExecutorPlugins({ global: globalDir, local: localDir });
  assert((getExecutor("bash") as any).tag === undefined && getExecutor("bash")!.type === "bash", "built-in bash is back once the plugin is gone");
}

console.log("\ninvalid plugins are skipped with a warning and do not break loading");
{
  plugin(localDir, "pipeliner-throws", `throw new Error("boom at import");\n`);
  plugin(localDir, "pipeliner-noexec", `export default function () {}\nexport const executor = { type: "x" };\n`);
  plugin(localDir, "pipeliner-notype", `export const executor = { execute: async () => ({}) };\n`);
  plugin(localDir, "pipeliner-emptydir", "unused", "readme.txt");
  const result = await loadExecutorPlugins({ global: globalDir, local: localDir });
  assert(result.warnings.length === 3, "one warning per broken plugin (empty dir ignored)");
  assert(result.warnings.some((w) => w.includes("pipeliner-throws") && w.includes("boom at import")), "import error reported with the plugin path");
  assert(result.warnings.some((w) => w.includes("pipeliner-noexec") && w.includes("no valid executor")), "missing execute reported");
  assert(getExecutor("alpha") !== undefined, "valid plugins still loaded");
}

console.log("\ndefault export object is accepted when there is no named 'executor' export");
{
  const dir = path.join(root, "defaults");
  plugin(dir, "pipeliner-default", `export default { type: "viadefault", async execute() { return {}; } };\n`);
  await loadExecutorPlugins({ global: dir, local: path.join(root, "nothing") });
  assert(getExecutor("viadefault") !== undefined, "default-exported executor object registered");
}

console.log("\nindex.ts is found as well as index.mjs");
{
  const dir = path.join(root, "ts");
  plugin(dir, "pipeliner-ts", `export const executor = { type: "viats", async execute() { return {}; } };\n`, "index.ts");
  await loadExecutorPlugins({ global: dir, local: path.join(root, "nothing") });
  assert(getExecutor("viats") !== undefined, "index.ts plugin loaded");
}

console.log("\nmissing plugin directories are fine");
{
  const result = await loadExecutorPlugins({ global: path.join(root, "nope1"), local: path.join(root, "nope2") });
  assert(result.loaded.length === 0 && result.warnings.length === 0, "nothing loaded, nothing reported");
  assert(listExecutors().length === 5, "only the built-ins remain");
}

console.log("\ndefaultPluginLocations");
{
  const loc = defaultPluginLocations("/proj");
  assert(loc.local === "/proj/.pi/extensions", "local is {cwd}/.pi/extensions");
  assert(loc.global === `${process.env.HOME}/.pi/extensions`, "global is ~/.pi/extensions");
  assert(loc.localNpm === "/proj/.pi/npm/node_modules", "local npm is {cwd}/.pi/npm/node_modules");
  assert(loc.globalNpm === "/tmp/npm/node_modules", "global npm is {agent dir}/npm/node_modules");
}

console.log("\nisValidExecutor");
{
  assert(!isValidExecutor(null) && !isValidExecutor({}) && !isValidExecutor({ type: "", execute() {} }), "rejects null, empty and blank type");
  assert(!isValidExecutor({ type: "t", execute() {}, validate: "no" }), "rejects non-function validate");
  assert(isValidExecutor({ type: "t", execute() {}, validate() {}, resolve() {}, report() {} }), "accepts a full executor");
}

console.log("\nparser uses plugin types only after they are loaded");
{
  await loadExecutorPlugins({ global: globalDir, local: localDir });
  assert(parsePipeline(JSON.stringify([{ id: "a", type: "alpha" }])).success, "plugin step type accepted by parsePipeline");
  await loadExecutorPlugins({ global: path.join(root, "nope1"), local: path.join(root, "nope2") });
  const r = parsePipeline(JSON.stringify([{ id: "a", type: "alpha" }]));
  assert(!r.success && r.error!.includes("Invalid type") && r.error!.includes("known types: prompt, python, bash, loop"), "unknown type rejected with the list of known types");
}

fs.rmSync(root, { recursive: true, force: true });
await loadExecutorPlugins({ global: path.join(os.tmpdir(), "x-none"), local: path.join(os.tmpdir(), "y-none") });

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
