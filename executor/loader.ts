import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { declaresExtensions, listPiExtensions, type PiExtension } from "./pi-extensions.js";
import { clearExecutors, isValidExecutor, registerExecutor, type ExecutorSource } from "./registry.js";
import { registerBuiltinExecutors } from "./builtin/index.js";

export const PLUGIN_DIR_PREFIX = "pipeliner-";
export const PLUGIN_PACKAGE_PREFIX = "pi-pipeliner-";
const INDEX_CANDIDATES = ["index.ts", "index.js", "index.mjs"];

export interface PluginLocations {
  global: string;
  local: string;
  agent?: string;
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
    global: path.join(os.homedir(), CONFIG_DIR_NAME, "extensions"),
    local: path.join(cwd, CONFIG_DIR_NAME, "extensions"),
    agent: path.resolve(getAgentDir(), "extensions"),
    globalNpm: path.resolve(getAgentDir(), "npm", "node_modules"),
    localNpm: path.join(cwd, CONFIG_DIR_NAME, "npm", "node_modules"),
  };
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function findPluginDirs(dir: string | undefined, prefix: string): string[] {
  if (!dir) return [];
  try {
    return fs.readdirSync(dir).sort().filter((name) => name.startsWith(prefix)).map((name) => path.join(dir, name)).filter(isDirectory);
  } catch {
    return [];
  }
}

function findPluginFiles(dir: string, piExtensions: PiExtension[]): string[] {
  const known = piExtensions.filter((e) => e.path === dir || e.path.startsWith(dir + path.sep));
  const enabled = known.filter((e) => e.enabled).map((e) => e.path);
  const index = INDEX_CANDIDATES.map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  if (!index) return enabled;
  const isEnabled = known.find((e) => e.path === index)?.enabled ?? (known.length === 0 || enabled.length > 0);
  return isEnabled ? [index] : [];
}

export async function loadExecutorPlugins(
  locations: PluginLocations = defaultPluginLocations(),
  findPiExtensions: () => Promise<PiExtension[]> = () => listPiExtensions(process.cwd()),
): Promise<LoadResult> {
  const result: LoadResult = { loaded: [], warnings: [] };
  let piExtensions: PiExtension[] = [];
  try {
    piExtensions = await findPiExtensions();
  } catch (err) {
    result.warnings.push(`Installed packages are not searched for executor plugins: ${err instanceof Error ? err.message : String(err)}`);
  }
  clearExecutors();
  registerBuiltinExecutors();
  const packageDirs = (scope: PiExtension["scope"], npmDir: string | undefined) => {
    const found = piExtensions.filter((e) => e.scope === scope && e.pluginDir).map((e) => e.pluginDir!);
    // pi does not list a package without pi.extensions, so its index file is used directly
    const undeclared = findPluginDirs(npmDir, PLUGIN_PACKAGE_PREFIX).filter((dir) => !declaresExtensions(dir));
    return [...new Set([...found, ...undeclared])].sort();
  };
  const sources: Array<[ExecutorSource, string[]]> = [
    ["global", packageDirs("global", locations.globalNpm)],
    ["global", findPluginDirs(locations.agent, PLUGIN_DIR_PREFIX)],
    ["global", findPluginDirs(locations.global, PLUGIN_DIR_PREFIX)],
    ["local", packageDirs("local", locations.localNpm)],
    ["local", findPluginDirs(locations.local, PLUGIN_DIR_PREFIX)],
  ];

  for (const [source, dirs] of sources) {
    for (const dir of dirs) {
      const invalid: string[] = [];
      let found = false;
      for (const entry of findPluginFiles(dir, piExtensions)) {
        let mod: any;
        try {
          // Usually not the copy that pi loads, so pi events registered in a plugin's default export do not see its running steps
          mod = await import(pathToFileURL(entry).href);
        } catch (err) {
          result.warnings.push(`Executor plugin skipped (${entry}): failed to load: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        const candidate = mod.executor ?? mod.default;
        if (!isValidExecutor(candidate)) {
          invalid.push(`Executor plugin skipped (${entry}): no valid executor exported (expected a named export "executor" with a string "type" and an "execute" function)`);
          continue;
        }
        found = true;
        const { overridden } = registerExecutor(candidate, source, entry);
        result.loaded.push({ type: candidate.type, source, origin: entry, overrides: overridden });
      }
      if (!found) result.warnings.push(...invalid);
    }
  }

  return result;
}
