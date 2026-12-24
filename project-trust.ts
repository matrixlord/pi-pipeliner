import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CONFIG_DIR_NAME, getAgentDir, hasTrustRequiringProjectResources, parseArgs, ProjectTrustStore, SettingsManager } from "@earendil-works/pi-coding-agent";

const PIPELINER_FOLDERS = ["npm", "pipelines", "scripts", "state"];
const ASKED_AT_START = Symbol.for("pipeliner.trustAskedAtStart");

function sameFolder(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

export function rememberIfPiAsksForTrust(ctx: any): void {
  (globalThis as any)[ASKED_AT_START] ??= sameFolder(process.cwd(), ctx.cwd) && hasTrustRequiringProjectResources(process.cwd());
}

export function isProjectTrusted(ctx: any, projectDir: string): boolean {
  if (path.isAbsolute(os.homedir()) && sameFolder(projectDir, os.homedir())) return true;
  if (sameFolder(projectDir, ctx.cwd)) {
    if (!ctx.isProjectTrusted()) return false;
    // Also true when pi never asked, because pi does not protect files that only Pipeliner uses, such as .pi/pipelines.
    // So trust the project only if pi asked, with --approve or with a saved decision
    if ((globalThis as any)[ASKED_AT_START] || parseArgs(process.argv.slice(2)).projectTrustOverride) return true;
  }
  const hasProjectFiles = hasTrustRequiringProjectResources(projectDir)
    || PIPELINER_FOLDERS.some((name) => fs.existsSync(path.join(projectDir, CONFIG_DIR_NAME, name)));
  if (!hasProjectFiles) return true;
  const saved = new ProjectTrustStore(getAgentDir()).get(projectDir);
  return saved ?? SettingsManager.create(projectDir, getAgentDir(), { projectTrusted: false }).getDefaultProjectTrust() === "always";
}
