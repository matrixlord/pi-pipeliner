import * as fs from "fs";
import * as path from "path";
import { DefaultPackageManager, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";

const PLUGIN_NAME = /^(pi-)?pipeliner-./;

export interface PiExtension {
  path: string;
  enabled: boolean;
  scope: "global" | "local";
  // Only set for a plugin outside the extension folders: a package or a path in pi's settings
  pluginDir?: string;
}

function readPackage(dir: string): any {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) ?? {};
  } catch {
    return {};
  }
}

export function declaresExtensions(dir: string): boolean {
  return readPackage(dir).pi?.extensions?.length > 0;
}

function parentDirs(file: string): string[] {
  const parent = path.dirname(file);
  return parent === file ? [] : [parent, ...parentDirs(parent)];
}

function findPluginDir(file: string, packageRoot?: string): string | undefined {
  const dirs = file === packageRoot ? [file] : parentDirs(file);
  const last = dirs.findIndex((dir) => packageRoot ? dir === packageRoot : declaresExtensions(dir));
  return dirs.slice(0, Math.max(last, 0) + 1)
    .find((dir) => [dir, String(readPackage(dir).name)].some((name) => PLUGIN_NAME.test(path.basename(name))));
}

// /pipe loads plugins only after the trust check, so project settings can be read
export async function listPiExtensions(cwd: string): Promise<PiExtension[]> {
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
  const { extensions } = await new DefaultPackageManager({ cwd, agentDir, settingsManager }).resolve(async () => "skip");
  return extensions.map(({ path: file, enabled, metadata }) => ({
    path: file,
    enabled,
    scope: metadata.scope === "project" ? "local" : "global",
    pluginDir: metadata.source === "auto" ? undefined : findPluginDir(file, metadata.baseDir),
  }));
}
