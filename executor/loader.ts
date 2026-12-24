import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { clearExecutors, isValidExecutor, registerExecutor, type ExecutorSource } from "./registry.js";
import { registerBuiltinExecutors } from "./builtin/index.js";

export const PLUGIN_DIR_PREFIX = "pipeliner-";
export const PLUGIN_PACKAGE_PREFIX = "pi-pipeliner-";
const INDEX_CANDIDATES = ["index.ts", "index.js", "index.mjs"];

export interface PluginLocations {
  global: string;
  local: string;
  globalNpm?: string;
  localNpm?: string;
}

export interface LoadedPlugin {
  type: string;
  source: ExecutorSource;
  origin: string;
  overrides?: { source: ExecutorSource; origin?: string };
}

export interface LoadResult {
  loaded: LoadedPlugin[];
  warnings: string[];
}

export function defaultPluginLocations(cwd: string = process.cwd()): PluginLocations {
  return {
    global: path.join(os.homedir(), ".pi", "extensions"),
    local: path.join(cwd, ".pi", "extensions"),
    globalNpm: path.join(getAgentDir(), "npm", "node_modules"),
    localNpm: path.join(cwd, ".pi", "npm", "node_modules"),
  };
}

function findPluginEntries(dir: string, prefix: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
  const entries: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const pluginDir = path.join(dir, name);
    try {
      if (!fs.statSync(pluginDir).isDirectory()) continue;
    } catch {
      continue;
    }
    const index = INDEX_CANDIDATES.map((f) => path.join(pluginDir, f)).find((f) => fs.existsSync(f));
    if (index) entries.push(index);
  }
  return entries;
}

export async function loadExecutorPlugins(locations: PluginLocations = defaultPluginLocations()): Promise<LoadResult> {
  const result: LoadResult = { loaded: [], warnings: [] };
  clearExecutors();
  registerBuiltinExecutors();
  const sources: Array<[ExecutorSource, string | undefined, string]> = [
    ["global", locations.globalNpm, PLUGIN_PACKAGE_PREFIX],
    ["global", locations.global, PLUGIN_DIR_PREFIX],
    ["local", locations.localNpm, PLUGIN_PACKAGE_PREFIX],
    ["local", locations.local, PLUGIN_DIR_PREFIX],
  ];

  for (const [source, dir, prefix] of sources) {
    if (!dir) continue;
    for (const entry of findPluginEntries(dir, prefix)) {
      let mod: any;
      try {
        mod = await import(pathToFileURL(entry).href);
      } catch (err) {
        result.warnings.push(`Executor plugin skipped (${entry}): failed to load: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      const candidate = mod.executor ?? mod.default;
      if (!isValidExecutor(candidate)) {
        result.warnings.push(`Executor plugin skipped (${entry}): no valid executor exported (expected a named export "executor" with a string "type" and an "execute" function)`);
        continue;
      }
      const { overridden } = registerExecutor(candidate, source, entry);
      result.loaded.push({ type: candidate.type, source, origin: entry, overrides: overridden });
    }
  }

  return result;
}
