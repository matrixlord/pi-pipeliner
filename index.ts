import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parsePipeline, validatePipeline } from "./pipeline/parser.js";
import { executePipeline } from "./executor/executor.js";
import { generateReport } from "./reporter/report.js";
import { findPipelineFile } from "./utils.js";
import { initDebugLogger, resetDebugLogger, debugLogSection, debugLog, getLogPath } from "./debug-logger.js";
import * as fs from "fs";

export default function (pi: ExtensionAPI) {
  pi.registerCommand("pipe", {
    description: "Execute a pipeline from a JSON file",
    handler: async (args, ctx) => {
      let rawArgs: string;
      if (typeof args === "string") {
        rawArgs = args;
      } else if (Array.isArray(args)) {
        rawArgs = args.join(" ");
      } else {
        rawArgs = String(args ?? "");
      }

      const debugMode = rawArgs.startsWith("--debug ") || rawArgs === "--debug";
      const cleanArgs = debugMode ? rawArgs.slice(8).trim() : rawArgs.trim();

      const parts = cleanArgs.trim().split(/\s+/);
      
      if (parts.length === 0 || !parts[0]) {
        ctx.ui.notify("Usage: /pipe [--debug] <pipeline-name> [optional user prompt]", "error");
        return { success: false, error: "Missing pipeline name" };
      }

      const pipelineName = parts[0];
      const userPrompt = parts.slice(1).join(" ");

      // Real-time progress via footer status (non-blocking, always visible)
      let currentStepId = "";
      const updateStatus = (stepId: string) => {
        if (stepId !== currentStepId) {
          currentStepId = stepId;
          ctx.ui.setStatus("pipeliner", `Executing: ${stepId}`);
        }
      };

      // Find pipeline file using the search order
      const baseDir = process.cwd();
      let foundPipeline: { path: string; fullPath: string; searchLocations: string[] };
      try {
        foundPipeline = findPipelineFile(pipelineName, baseDir);
      } catch (err) {
        ctx.ui.notify((err as Error).message, "error");
        ctx.ui.setWorkingVisible(false);
        return { success: false, error: (err as Error).message };
      }

      let pipelineContent: string;
      try {
        pipelineContent = fs.readFileSync(foundPipeline.fullPath, "utf8");
      } catch (err) {
        const errorMsg = `Failed to read pipeline file: ${foundPipeline.fullPath}`;
        ctx.ui.notify(errorMsg, "error");
        ctx.ui.setWorkingVisible(false);
        return { success: false, error: errorMsg };
      }

      const parseResult = parsePipeline(pipelineContent);
      if (!parseResult.success) {
        ctx.ui.notify(`Parse failed: ${parseResult.error}`, "error");
        ctx.ui.setWorkingVisible(false);
        return { success: false, error: parseResult.error };
      }

      const validateResult = validatePipeline(parseResult.pipeline, foundPipeline.fullPath);
      if (!validateResult.success) {
        let errorMsg = "Pipeline validation failed:";
        for (const error of validateResult.errors) {
          errorMsg += `\n${error}`;
        }
        ctx.ui.notify(errorMsg, "error");
        ctx.ui.setWorkingVisible(false);
        return { success: false, error: errorMsg };
      }

      const pipelineData = parseResult.pipeline;
      
      // Initialize debug logging if --debug flag is present
      let logPath: string | null = null;
      if (debugMode) {
        resetDebugLogger();
        initDebugLogger(foundPipeline.fullPath);
        logPath = getLogPath();
        debugLogSection("PIPELINE SETUP");
        debugLog(`Pipeline: ${foundPipeline.path}`);
        debugLog(`Full path: ${foundPipeline.fullPath}`);
        debugLog(`Search locations: ${foundPipeline.searchLocations.join(", ")}`);
        debugLog(`Steps: ${pipelineData.length} (${pipelineData.map((s: any) => `${s.id}:${s.type}`).join(", ")})`);
        debugLog(`User prompt: ${userPrompt || "(none)"}`);
      }

      const breadcrumbState = { current: "" };
      const debugCtx = {
        ui: ctx.ui,
        isIdle: () => ctx.isIdle(),
        hasUI: true,
        model: ctx.model,
        modelRegistry: ctx.modelRegistry,
        pipelinePath: foundPipeline.fullPath,
        searchLocations: foundPipeline.searchLocations,
        updateStatus,
        isDebug: debugMode,
        breadcrumbState,
      };
      // Animated pipeline indicator — spins for the entire execution duration
      const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
      let spinnerTick = 0;
      const widgetLabel = `Running pipeline: ${foundPipeline.path}...`;
      const updateWidget = () => {
        const line = breadcrumbState.current
          ? `${spinnerFrames[spinnerTick % spinnerFrames.length]}  ${breadcrumbState.current}`
          : `${spinnerFrames[spinnerTick % spinnerFrames.length]}  ${widgetLabel}`;
        ctx.ui.setWidget("pipeline-running", [line]);
        spinnerTick++;
      };
      updateWidget();
      const spinnerInterval = setInterval(updateWidget, 80);

      let executionResult;
      try {
        executionResult = await executePipeline(
          pipelineData,
          userPrompt,
          foundPipeline.fullPath,
          debugCtx
        );
      } finally {
        clearInterval(spinnerInterval);
        ctx.ui.setWidget("pipeline-running", undefined);
        ctx.ui.setWorkingMessage(undefined);
      }

      // Append log path to report in debug mode
      let report = generateReport(executionResult, foundPipeline);
      if (debugMode && logPath) {
        report += `\n\nFull debug log: ${logPath}`;
      }

      // Clear status when done
      ctx.ui.setStatus("pipeliner", undefined);

      // Always display the report via notify (command handlers don't auto-display return values)
      const reportNotifyType = executionResult.failed ? "error" : "info";
      ctx.ui.notify(`=== Pipeline Execution Report ===\n${report}`, reportNotifyType);
      return { success: !executionResult.failed, report };
    },
  });
}
