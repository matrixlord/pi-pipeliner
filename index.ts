import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parsePipeline, validatePipeline } from "./pipeline/parser.js";
import { executePipeline } from "./executor/executor.js";
import { UsageTracker } from "./executor/usage-tracker.js";
import { RunningSteps } from "./executor/running-steps.js";
import { generateReport } from "./reporter/report.js";
import { loadExecutorPlugins } from "./executor/loader.js";
import { findPipelineFile } from "./utils.js";
import { isProjectTrusted, rememberIfPiAsksForTrust } from "./project-trust.js";
import { initDebugLogger, resetDebugLogger, debugLogSection, debugLog, getLogPath } from "./debug-logger.js";
import * as fs from "fs";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => rememberIfPiAsksForTrust(ctx));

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

      const baseDir = process.cwd();
      if (!isProjectTrusted(ctx, baseDir)) {
        const errorMsg = `Pipelines run only in trusted projects. To trust ${baseDir}, start pi there, run /trust and restart pi.`;
        ctx.ui.notify(errorMsg, "error");
        return { success: false, error: errorMsg };
      }

      // Find pipeline file using the search order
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

      const pluginLoad = await loadExecutorPlugins();
      for (const warning of pluginLoad.warnings) {
        ctx.ui.notify(warning, "warning");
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
        if (pluginLoad.loaded.length === 0) {
          debugLog(`Executor plugins: (none loaded)`);
        }
        for (const plugin of pluginLoad.loaded) {
          const overrides = plugin.overrides ? ` (overrides ${plugin.overrides.source}${plugin.overrides.origin ? `: ${plugin.overrides.origin}` : ""})` : "";
          debugLog(`Executor plugin loaded: type "${plugin.type}" [${plugin.source}] ${plugin.origin}${overrides}`);
        }
        for (const warning of pluginLoad.warnings) {
          debugLog(`[WARN] ${warning}`);
        }
      }

      // Read once: after /new, /resume, /fork or /reload pi makes every ctx access throw
      const ui = ctx.ui;
      const runningSteps = new RunningSteps();
      const usage = new UsageTracker();
      const debugCtx = {
        ui,
        isIdle: () => ctx.isIdle(),
        hasUI: true,
        model: ctx.model,
        modelRegistry: ctx.modelRegistry,
        pipelinePath: foundPipeline.fullPath,
        searchLocations: foundPipeline.searchLocations,
        isDebug: debugMode,
        runningSteps,
        usage,
      };
      // Animated pipeline indicator: spins for the entire execution duration
      const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
      let spinnerTick = 0;
      const updateWidget = () => {
        const line = `${spinnerFrames[spinnerTick % spinnerFrames.length]}  Running pipeline: ${pipelineName}`;
        ui.setWidget("pipeline-running", [line]);
        spinnerTick++;
      };
      let runningText = "";
      const updateRunning = () => {
        const text = runningSteps.lines().join("\n");
        if (text === runningText) return;
        runningText = text;
        ui.notify(text, "info");
      };
      updateWidget();
      const spinnerInterval = setInterval(() => { updateWidget(); updateRunning(); }, 80);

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
        updateRunning();
        ui.setWidget("pipeline-running", undefined);
        ui.setWorkingMessage(undefined);
      }

      let report = [generateReport(executionResult, foundPipeline), usage.report()].filter(Boolean).join("\n\n");
      // Append log path to report in debug mode
      if (debugMode && logPath) {
        report += `\n\nFull debug log: ${logPath}`;
      }

      // Always display the report via notify (command handlers don't auto-display return values)
      const reportNotifyType = executionResult.failed ? "error" : "info";
      ui.notify(`=== Pipeline Execution Report ===\n${report}`, reportNotifyType);
      return { success: !executionResult.failed, report };
    },
  });
}
