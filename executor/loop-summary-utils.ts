import * as fs from "fs";

export const DEFAULT_SUMMARY_TYPE = "prompt";

export interface RanChild {
  id: string;
  output: string;
  inputSkipped: boolean;
}

function stripFrontmatterText(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---")) return normalized;
  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) return normalized;
  return normalized.slice(endIndex + 4).trim();
}

export function buildSummaryPrompt(
  ranChildren: RanChild[],
  prevSummary: string,
  iteration: number,
  wordLimit: number,
  customPreamblePath?: string
): string {
  const parts: string[] = [];

  if (customPreamblePath) {
    const raw = fs.readFileSync(customPreamblePath, "utf8");
    parts.push(stripFrontmatterText(raw));
  } else {
    parts.push(`You are a summarization assistant. Your job is to maintain a running record of what has been accomplished across iterations of a development loop.`);
  }

  if (prevSummary) {
    parts.push(`## Running Summary (previous iterations)\n${prevSummary}`);
  }

  const stepOutputLines: string[] = [`## Iteration ${iteration} — Step Outputs`];
  for (const child of ranChildren) {
    stepOutputLines.push(`### ${child.id}`);
    if (child.inputSkipped) {
      stepOutputLines.push(`(skipped — inputEscapeCondition matched)`);
    } else {
      stepOutputLines.push(child.output);
    }
  }
  parts.push(stepOutputLines.join("\n"));

  parts.push(`---

Instructions:
- Write one section per step using the step's id as the heading.
- Each section must be at most ${wordLimit} words.
- If a "Running Summary" is provided above, merge it with this iteration's outputs into one unified document. Do not list iterations separately — collapse everything into a single cohesive record.
- Focus on: what was actually done or changed, what was decided, what problems were identified, what was fixed.
- Omit internal reasoning, tool calls, and implementation details.
- Output only the merged summary. No preamble, no commentary.`);

  return parts.join("\n\n");
}

const SUMMARY_HEADER_PATTERN = /^Summary of iterations 1–\d+\. Current iteration: \d+\.\n\n/;

export function addSummaryHeader(summary: string, iteration: number): string {
  return `Summary of iterations 1–${iteration}. Current iteration: ${iteration + 1}.\n\n${summary}`;
}

export function stripSummaryHeader(summary: string): string {
  return summary.replace(SUMMARY_HEADER_PATTERN, "");
}
