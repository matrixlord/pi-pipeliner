import * as fs from "fs";
import * as os from "os";
import { dirname } from "path";
import { fileURLToPath } from "url";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";

const EXTENSION_BASE_PATH = dirname(fileURLToPath(import.meta.url));

export function findPipelineFile(pipelineName: string, baseDir: string): {
  path: string;
  fullPath: string;
  searchLocations: string[];
} {
  const pipelineFilename = `${pipelineName}.json`;

  // Search locations in order:
  // 1. {project-root}/.pi/pipelines/
  const projectPipelinePath = `${baseDir}/${CONFIG_DIR_NAME}/pipelines/${pipelineFilename}`;

  // 2. ~/.pi/pipelines/
  const homePipelinePath = `${os.homedir()}/${CONFIG_DIR_NAME}/pipelines/${pipelineFilename}`;

  // 3. {extension-folder}/pipelines/ (fallback)
  const extensionPipelinePath = `${EXTENSION_BASE_PATH}/pipelines/${pipelineFilename}`;
  
  // Check in order and return the first one that exists
  if (fs.existsSync(projectPipelinePath)) {
    return {
      path: pipelineFilename,
      fullPath: projectPipelinePath,
      searchLocations: [projectPipelinePath, homePipelinePath, extensionPipelinePath]
    };
  }
  
  if (fs.existsSync(homePipelinePath)) {
    return {
      path: pipelineFilename,
      fullPath: homePipelinePath,
      searchLocations: [homePipelinePath, extensionPipelinePath]
    };
  }
  
  if (fs.existsSync(extensionPipelinePath)) {
    return {
      path: pipelineFilename,
      fullPath: extensionPipelinePath,
      searchLocations: [extensionPipelinePath]
    };
  }
  
  throw new Error(`Pipeline file not found: ${pipelineName}.json (checked {cwd}/${CONFIG_DIR_NAME}/pipelines/, ~/${CONFIG_DIR_NAME}/pipelines/, {extension}/pipelines/)`);
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return [hours && `${hours}h`, minutes && `${minutes}m`, `${total % 60}s`].filter(Boolean).join(" ");
}
