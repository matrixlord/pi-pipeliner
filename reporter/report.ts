import type {
  PromptExecutionResult,
  PythonCallResult,
  BashCallResult,
  LoopExecutionResult,
  PipelineExecutionResult
} from "../pipeline/types.js";
import { getExecutor } from "../executor/registry.js";
import { formatDuration } from "../utils.js";

export function generateReport(result: PipelineExecutionResult, pipelineInfo?: { path: string; fullPath: string; searchLocations: string[] }): string {
  const lines: string[] = [];

  lines.push(`Pipeline Execution Report`);
  lines.push("=========================");

  if (result.failed) {
    lines.push("*** PIPELINE FAILED ***");
    lines.push(`Failure reason: ${result.failReason || "unknown"}`);
    lines.push("");
  }

  lines.push(`Pipeline file: ${pipelineInfo?.path || result.pipelinePath}`);
  lines.push(`Full path: ${pipelineInfo?.fullPath || result.pipelinePath}`);
  if (pipelineInfo && pipelineInfo.searchLocations.length > 0) {
    lines.push("Search locations:");
    for (const loc of pipelineInfo.searchLocations) {
      lines.push(`  - ${loc}`);
    }
  }
  lines.push(`Started: ${new Date(result.startTime).toISOString()}`);
  lines.push(`Ended: ${new Date(result.endTime).toISOString()}`);
  lines.push(`Duration: ${formatDuration(result.totalDurationMs)}`);
  lines.push("");

  for (const step of result.steps) {
    const customReport = (step as any).stepType ? getExecutor((step as any).stepType)?.report : undefined;
    if (customReport) {
      lines.push(...customReport(step));
      lines.push("");
      continue;
    }

    let stepType: string;
    if ("promptUsed" in step && "variableResolutions" in step) {
      stepType = "prompt";
    } else if ("exitCode" in step && "command" in step) {
      const s = step as any;
      stepType = s.file ? "python" : "bash";
    } else if ("iterations" in step && "stoppedBecause" in step) {
      stepType = "loop";
    } else if ((step as any).stepType) {
      stepType = "custom";
    } else {
      stepType = "unknown";
    }

    switch (stepType) {
      case "prompt": {
        const promptStep = step as PromptExecutionResult;
        if ((promptStep as any).modelFailed) {
          lines.push(`Prompt Step (FAILED): ${promptStep.stepId}`);
        } else {
          lines.push(`Prompt Step: ${promptStep.stepId}`);
        }
        if ((promptStep as any).modelFailed) {
          lines.push("  Status: FAILED — no response from model");
          lines.push(`  Timestamp: ${new Date(promptStep.timestamp).toISOString()}`);
          if (promptStep.selectedPrompt) {
            lines.push(`  Selected prompt: ${promptStep.selectedPrompt}`);
          }
        } else if ((promptStep as any).escaped !== undefined) {
          lines.push("  Status: SKIPPED");
          const inputRes = (step as any).inputResolutions;
          if (inputRes && inputRes.length > 0) {
            // Skipped via standalone `input` field
            for (const ir of inputRes) {
              lines.push(`  Input: ${JSON.stringify(ir.resolved)} (${ir.resolved.length} chars)`);
            }
          } else if (typeof (promptStep as any).escaped === "object" && (promptStep as any).escaped.reason) {
            // Skipped via assembled prompt text
            lines.push(`  Escape reason: ${promptStep.escaped ? String((promptStep as any).escaped.reason) : "(input escape condition matched in assembled prompt)"}`);
          } else {
            lines.push("  Reason: Input escape condition matched");
          }
        } else {
          lines.push(`  Timestamp: ${new Date(promptStep.timestamp).toISOString()}`);
          const out = promptStep.output || "";
          lines.push(`  Output (${out.length} chars): ${out.substring(0, 300)}${out.length > 300 ? "..." : ""}`);

          if (promptStep.selectedPrompt) {
            lines.push(`  Selected prompt: ${promptStep.selectedPrompt}`);
          }

          if (promptStep.tokenInput !== undefined) {
            lines.push("  Token input: " + promptStep.tokenInput);
          }

          if (promptStep.tokenOutput !== undefined) {
            lines.push("  Token output: " + promptStep.tokenOutput);
          }
        }

        const promptUsed = promptStep.promptUsed || "";
        if (!(promptStep as any).modelFailed) {
          if (promptUsed.length > 0 && !(promptStep as any).escaped) {
            lines.push(`  Prompt preview: ${promptUsed.substring(0, 200)}...`);
          } else if ((promptStep as any).escaped === undefined) {
            lines.push(`  Prompt preview: ${promptUsed.substring(0, 200)}${promptUsed.length > 200 ? "..." : ""}`);
          }
        }

        if (promptStep.variableResolutions && promptStep.variableResolutions.length > 0) {
          lines.push("  Variable resolutions:");
          for (const vr of promptStep.variableResolutions) {
            lines.push(`    - ${vr.original} -> ${vr.resolved}`);
          }
        }
        break;
      }

      case "python": {
        const pythonStep = step as PythonCallResult;
        if ((step as any).escaped !== undefined) {
          lines.push("Python Step (SKIPPED): " + pythonStep.stepId);
          const inputRes = (step as any).inputResolutions;
          if (inputRes && inputRes.length > 0) {
            for (const ir of inputRes) {
              lines.push(`  Input: ${JSON.stringify(ir.resolved)} (${ir.resolved.length} chars)`);
            }
          } else if (typeof (step as any).escaped === "object" && (step as any).escaped.reason) {
            lines.push(`  Escape reason: ${(step as any).escaped.reason}`);
          } else {
            lines.push("  Reason: Input escape condition matched");
          }
        } else {
          if ((step as any).timedOut) {
            lines.push("Python Step (TIMED OUT): " + pythonStep.stepId);
          } else {
            lines.push("Python Step: " + pythonStep.stepId);
          }
          lines.push(`  Timestamp: ${new Date(pythonStep.timestamp).toISOString()}`);
          if (pythonStep.file) {
            lines.push(`  File: ${pythonStep.file}`);
          }
          lines.push(`  Command: ${pythonStep.command}`);
          if (pythonStep.args && pythonStep.args.length > 0) {
            lines.push("  Args: " + pythonStep.args.join(" "));
          }
          lines.push(`  Exit code: ${pythonStep.exitCode}`);
          if ((step as any).timedOut) {
            lines.push("  Status: Process was killed for exceeding timeout");
          }
          lines.push(`  Output length: ${(pythonStep.output || "").length} characters`);
        }
        break;
      }

      case "bash": {
        const bashStep = step as BashCallResult;
        if ((step as any).escaped !== undefined) {
          lines.push("Bash Step (SKIPPED): " + bashStep.stepId);
          const inputRes = (step as any).inputResolutions;
          if (inputRes && inputRes.length > 0) {
            for (const ir of inputRes) {
              lines.push(`  Input: ${JSON.stringify(ir.resolved)} (${ir.resolved.length} chars)`);
            }
          } else if (typeof (step as any).escaped === "object" && (step as any).escaped.reason) {
            lines.push(`  Escape reason: ${(step as any).escaped.reason}`);
          } else {
            lines.push("  Reason: Input escape condition matched");
          }
        } else {
          if ((step as any).timedOut) {
            lines.push("Bash Step (TIMED OUT): " + bashStep.stepId);
          } else {
            lines.push("Bash Step: " + bashStep.stepId);
          }
          lines.push(`  Timestamp: ${new Date(bashStep.timestamp).toISOString()}`);
          lines.push(`  Command: ${bashStep.command}`);
          if (bashStep.args && bashStep.args.length > 0) {
            lines.push("  Args: " + bashStep.args.join(" "));
          }
          lines.push(`  Exit code: ${bashStep.exitCode}`);
          if ((step as any).timedOut) {
            lines.push("  Status: Process was killed for exceeding timeout");
          }
          lines.push(`  Output length: ${(bashStep.output || "").length} characters`);
        }
        break;
      }

      case "loop": {
        renderLoopResult(step as LoopExecutionResult, lines, "Loop Step");
        break;
      }

      case "custom": {
        const custom = step as any;
        const title = custom.escaped !== undefined ? " (SKIPPED)" : custom.failed ? " (FAILED)" : "";
        lines.push(`${custom.stepType} Step${title}: ${custom.stepId}`);
        if (custom.failed) {
          lines.push(`  Status: FAILED — ${custom.failReason || "unknown"}`);
        }
        lines.push(`  Timestamp: ${new Date(custom.timestamp).toISOString()}`);
        lines.push(`  Output length: ${(custom.output || "").length} characters`);
        break;
      }

      default:
        lines.push("Unknown Step: " + (step as any).stepId || "unnamed");
    }
    lines.push("");
  }

  return lines.join("\n");
}

function isLoopExecutionResult(child: any): child is LoopExecutionResult {
  return (
    child !== null &&
    typeof child === "object" &&
    "iterations" in child &&
    "stoppedBecause" in child &&
    "childrenResults" in child
  );
}

function renderLoopResult(loopStep: LoopExecutionResult, lines: string[], label: string): void {
  lines.push(`${label}: ${loopStep.stepId}`);
  lines.push(`  Timestamp: ${new Date(loopStep.timestamp).toISOString()}`);
  lines.push(`  Iterations: ${loopStep.iterations}`);
  lines.push(`  Stopped because: ${loopStep.stoppedBecause}`);

  if ((loopStep as any).summary) {
    const summary: string = (loopStep as any).summary;
    const wordCount = summary.trim().split(/\s+/).filter(Boolean).length;
    const preview = summary.length > 400 ? summary.substring(0, 400) + "..." : summary;
    lines.push(`  Running summary (${wordCount} words):`);
    lines.push(`    ${preview.replace(/\n/g, "\n    ")}`);
  }

  const childrenResults = loopStep.childrenResults || [];

  // Render nested LoopExecutionResult items recursively
  for (const child of childrenResults) {
    if (isLoopExecutionResult(child)) {
      const nestedLines: string[] = [];
      renderLoopResult(child, nestedLines, "  Nested Loop Step");
      lines.push(...nestedLines);
    }
  }

  // Count input-skipped iterations for summary info
  let inputSkippedCount = 0;
  let maxIterationSeen = 0;
  for (const child of childrenResults) {
    if ((child as any).stepId && typeof (child as any).stepId === "string") {
      const m = String(child.stepId).match(/^iteration_(\d+)/);
      if (m) {
        maxIterationSeen = Math.max(maxIterationSeen, parseInt(m[1]));
      }
    }
  }

  // Show input escape condition info when present in children results
  const hasInputEscapeData = childrenResults.some((c: any) => c._inputSkippedMeta || (c.iterationSkippedByInputEscapeCondition));

  if (hasInputEscapeData && maxIterationSeen > 0) {
    lines.push(`  Max iterations processed: ${maxIterationSeen}`);
    // Count actual skipped iterations by looking for iteration markers
    const seenIterations = new Set<number>();
    let escapedIterCount = 0;

    for (const child of childrenResults) {
      if ((child as any).stepId && typeof (child.stepId) === "string") {
        // Check for input-skipped marker
        const meta = (child as any)._inputSkippedMeta || (child as any).iterationSkippedByInputEscapeCondition;
        let iterNum: number | undefined;

        if ((child as any).__inputDisplayOnly) {
          // Input display only — skip for counting, but show in debug
          continue;
        }

        const m = String(child.stepId).match(/^iteration_(\d+)/);
        if (m) {
          iterNum = parseInt(m[1]);
        } else if (meta && meta.iteration !== undefined) {
          iterNum = meta.iteration;
        }

        if (iterNum !== undefined) {
          seenIterations.add(iterNum);
          // Check if this iteration was input-skipped
          const isInputSkipped = !!(child as any)._inputSkippedMeta || !!meta?.iterationSkippedByInputEscapeCondition;
          if (isInputSkipped && !seenIterations.has(iterNum)) {
            escapedIterCount++;
          }
        }
      }
    }

    // Count skipped iterations more precisely by checking for iteration markers with input skip metadata
    const iterMarkers = childrenResults.filter((c: any) => c.stepId?.startsWith("iteration_") && !String(c.stepId).includes("."));
    for (const marker of iterMarkers) {
      if ((marker as any)._inputSkippedMeta) {
        inputSkippedCount++;
      }
    }

    if (inputSkippedCount > 0 || escapedIterCount > 0) {
      const skipTotal = Math.max(inputSkippedCount, escapedIterCount);
      lines.push(`  Iterations skipped by input escape condition: ${skipTotal}`);
    }
  }

  // Show resolved loop input when available (from _inputDisplayOnly markers)
  for (const child of childrenResults) {
    if ((child as any).__inputDisplayOnly && (child as any).promptUsed) {
      lines.push(`  Loop input preview: ${(child as any).promptUsed}`);
    }
  }

  // Show detailed info about skipped iterations in debug mode or when there are escapes
  const escapedChildren = childrenResults.filter((c: any) => c.escaped !== undefined && !!(c as any)._inputSkippedMeta || (c as any).iterationSkippedByInputEscapeCondition);
  let allResultCount = 0;

  for (const child of childrenResults) {
    if ((child as any).__inputDisplayOnly) continue;
    if (isLoopExecutionResult(child)) continue; // already rendered recursively
    allResultCount++;
  }

  const totalEscapedOrSpecial = escapedChildren.length + inputSkippedCount;
  let displayCount = Math.min(allResultCount, 5);

  if (allResultCount > 10 || totalEscapedOrSpecial > 0) {
    lines.push(`  Children results (${allResultCount} total):`);
    for (let i = 0; i < allResultCount && i < 20; i++) {
      // Find the actual result at index i, skipping input-only markers and nested loops
      let idx = 0;
      for (const child of childrenResults) {
        if ((child as any).__inputDisplayOnly) continue;
        if (isLoopExecutionResult(child)) continue;

        if (idx === i && idx < 20) {
          const resultEntry = child;
          const meta = (resultEntry as any)._inputSkippedMeta || (resultEntry as any).iterationSkippedByInputEscapeCondition;
          let iterNum: number | undefined;

          if ((resultEntry as any).stepId && typeof (resultEntry.stepId) === "string") {
            const m = String(resultEntry.stepId).match(/^iteration_(\d+)/);
            if (m) {
              iterNum = parseInt(m[1]);
            }
          } else if (meta?.iteration !== undefined) {
            iterNum = meta.iteration;
          }

          if ((resultEntry as any).escaped || !!(resultEntry as any)._inputSkippedMeta || (resultEntry as any).iterationSkippedByInputEscapeCondition) {
            // Check for input-escape details
            const skipInfo = (resultEntry as any)._inputSkippedMeta;
            lines.push(`    - ${iterNum ? `Iteration ${iterNum}` : resultEntry.stepId} (SKIPPED)`);
            if (skipInfo?.resolvedInput) {
              const inpPreview = String(skipInfo.resolvedInput).substring(0, 150);
              lines.push(`      Input: "${inpPreview}${String(skipInfo.resolvedInput).length > 150 ? '...' : ''}"`);
            }
          } else if (resultEntry.stepId) {
            const sid = String(resultEntry.stepId);
            // Strip iteration_ prefix for cleaner display
            let cleanSid: string;
            const m2 = sid.match(/iteration_(\d+).(?:__INPUT__|(.+))/);
            if (m2 && m2[1]) {
              cleanSid = `Iter ${m2[1]}: ${m2[2] || "input"}`;
            } else {
              cleanSid = sid.replace(/^iteration_\d+./, "");
            }
            const statusStr = (resultEntry as any).timedOut ? "timeout" : ((resultEntry as any).output ? "success" : "unknown");
            lines.push(`    - ${cleanSid} (${statusStr})`);
          } else {
            lines.push(`    - Unknown step in iteration ${iterNum || '?'} (` + ((resultEntry as any).timedOut ? "timeout" : (resultEntry as any).exitCode !== undefined && (resultEntry as any).output ? "success" : "unknown") + ")");
          }
        }
        idx++;
      }
    }
  } else if (allResultCount > 0) {
    lines.push("  Children results:");
    let idx = 0;
    for (const child of childrenResults) {
      if ((child as any).__inputDisplayOnly) continue;
      if (isLoopExecutionResult(child)) continue;

      if (idx >= displayCount && idx < allResultCount - 5) {
        // Show truncated count
        const remaining = allResultCount - displayCount;
        lines.push(`    ... and ${remaining} more`);
        break;
      }

      if (idx >= displayCount) continue;

      const resultEntry = child;
      const meta = (resultEntry as any)._inputSkippedMeta || (resultEntry as any).iterationSkippedByInputEscapeCondition;
      let iterNum: number | undefined;

      if ((resultEntry as any).stepId && typeof (resultEntry.stepId) === "string") {
        const m = String(resultEntry.stepId).match(/^iteration_(\d+)/);
        if (m) {
          iterNum = parseInt(m[1]);
        }
      } else if (meta?.iteration !== undefined) {
        iterNum = meta.iteration;
      }

      if ((resultEntry as any).escaped || !!(resultEntry as any)._inputSkippedMeta || (resultEntry as any).iterationSkippedByInputEscapeCondition) {
        lines.push(`    - Iteration ${iterNum} (${resultEntry.stepId}) SKIPPED`);
      } else if (resultEntry.stepId) {
        const sid = String(resultEntry.stepId);
        let cleanSid: string;
        const m2 = sid.match(/iteration_(\d+).(?:__INPUT__|(.+))/);
        if (m2 && m2[1]) {
          cleanSid = `Iter ${m2[1]}: ${m2[2] || "input"}`;
        } else {
          cleanSid = sid.replace(/^iteration_\d+./, "");
        }
        lines.push(`    - ${cleanSid}: ${(resultEntry as any).timedOut ? "timeout" : (resultEntry as any).output ? "success" : "(unknown)"}`);
      } else {
        const statusStr = (resultEntry as any).timedOut ? "timeout" : ((resultEntry as any).exitCode !== undefined && (resultEntry as any).output ? "success" : "unknown");
        lines.push(`    - Iteration ${iterNum || '?'} (${statusStr})`);
      }

      idx++;
    }
  } else {
    // All iterations were input-skipped — show summary instead
    if (inputSkippedCount > 0) {
      lines.push(`  Children results: all ${maxIterationSeen} iteration(s) skipped by input escape condition`);

      // Show the resolved inputs that caused skips
      for (const child of childrenResults) {
        const meta = (child as any)._inputSkippedMeta;
        if (meta?.resolvedInput !== undefined) {
          lines.push(`    - Resolved input: "${String(meta.resolvedInput).substring(0, 200)}"`);
        }
      }
    } else {
      lines.push("  Children results: no children executed");
    }
  }

  // Show escape condition details in debug mode or when escapes occurred
  if (totalEscapedOrSpecial > 0) {
    for (const child of childrenResults) {
      const meta = (child as any)._inputSkippedMeta || (child as any).iterationSkippedByInputEscapeCondition;
      if (meta?.resolvedInput !== undefined && !((child as any).__inputDisplayOnly)) {
        lines.push(`    Input that triggered skip: "${String(meta.resolvedInput).substring(0, 200)}"`);
        break; // Show first one only to avoid clutter
      }
    }
  }
}
