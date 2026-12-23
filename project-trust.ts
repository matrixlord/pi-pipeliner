import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { getAgentDir, hasTrustRequiringProjectResources, ProjectTrustStore, SettingsManager } from "@earendil-works/pi-coding-agent";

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
    if ((globalThis as any)[ASKED_AT_START]) return true;
  }
  const hasProjectFiles = hasTrustRequiringProjectResources(projectDir)
    || PIPELINER_FOLDERS.some((name) => fs.existsSync(path.join(projectDir, ".pi", name)));
  if (!hasProjectFiles) return true;
  const saved = new ProjectTrustStore(getAgentDir()).get(projectDir);
  return saved ?? SettingsManager.create(projectDir, getAgentDir(), { projectTrusted: false }).getDefaultProjectTrust() === "always";
}
