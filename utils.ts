import * as fs from "fs";
import { dirname } from "path";

const EXTENSION_BASE_PATH = dirname(new URL(import.meta.url).pathname);

export function findPipelineFile(pipelineName: string, baseDir: string): {
  path: string;
  fullPath: string;
  searchLocations: string[];
} {
  const pipelineFilename = `${pipelineName}.json`;

  // Search locations in order:
  // 1. {project-root}/.pi/pipelines/
  const projectPipelinePath = `${baseDir}/.pi/pipelines/${pipelineFilename}`;

  // 2. ~/.pi/agent/pipelines/
  const homePipelinePath = `${process.env.HOME || ""}/.pi/agent/pipelines/${pipelineFilename}`;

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
  
  throw new Error(`Pipeline file not found: ${pipelineName}.json (checked {cwd}/.pi/pipelines/, ~/.pi/agent/pipelines/, {extension}/pipelines/)`);
}
