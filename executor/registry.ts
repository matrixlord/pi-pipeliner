import type { StepUsage } from "./usage-tracker.js";

export interface ValidationHelpers {
  validateVariableRefs: (str: string | string[], stepId: string, errors: string[], allScopedPaths: Set<string>) => void;
  validateAppendOrPrepend: (value: string | string[], stepId: string, field: string, loopId?: string, stepLabel?: string) => string | null;
  validateSkills: (value: unknown, stepId: string, loopId?: string, stepLabel?: string) => string | null;
  validateModelField: (value: unknown, stepId: string, loopId?: string) => string | null;
  resolvePromptPath: (path: string, basePath: string) => string;
  resolveScriptPath: (path: string, basePath: string) => string;
  extractVariables: (str?: string) => Array<{ id: string; type: string }>;
}

export interface ValidateContext {
  helpers: ValidationHelpers;
  loopId?: string;
  validateChildren: (children: any[], loopId: string) => string | null;
}

export interface PipelineHelpers {
  findPipelineFile: (pipelineName: string, baseDir: string) => { path: string; fullPath: string; searchLocations: string[] };
  parsePipeline: (content: string) => { success: boolean; pipeline?: any[]; error?: string };
  validatePipeline: (pipeline: any[], basePath: string) => { success: boolean; errors?: string[] };
}

export interface ResolveContext {
  helpers: ValidationHelpers & PipelineHelpers;
  basePath: string;
  allScopedPaths: Set<string>;
  errors: string[];
  loopId?: string;
  resolveChildren: (children: any[], loopId: string) => void;
}

export interface ExecuteContext {
  basePath: string;
  variables: Record<string, string>;
  debugCtx: any;
  parentScope: string;
  breadcrumb: string;
  fullPath: string;
  isDebug: boolean;
  executeStep: (step: any, basePath: string, variables: Record<string, string>, debugCtx: any, parentScope: string, breadcrumb: string) => Promise<any>;
  helpers: Record<string, any>;
  usage: StepUsage;
  signal: AbortSignal;
}

export interface SummaryConfig {
  type?: string;
  path?: string;
  validator?: string;
  wordLimit?: number;
  [key: string]: any;
}

export interface SummaryValidateContext {
  helpers: ValidationHelpers;
  loopId: string;
}

export interface SummarizeContext {
  debugCtx: any;
  isDebug: boolean;
  loopId: string;
  iteration: number;
  helpers: Record<string, any>;
  usage: StepUsage;
  signal: AbortSignal;
}

export interface SummarySession {
  output: string;
  reply(message: string): Promise<string>;
  dispose(): void;
  readonly cutOff?: boolean;
}

export interface StepExecutor {
  type: string;
  container?: boolean;
  waitsForAsync?: boolean;
  validate?(step: any, ctx: ValidateContext): string | null;
  resolve?(step: any, ctx: ResolveContext): void;
  execute(step: any, ctx: ExecuteContext): Promise<any>;
  report?(result: any): string[];
  validateSummaryConfig?(config: SummaryConfig, ctx: SummaryValidateContext): string | null;
  summarize?(prompt: string, config: SummaryConfig, ctx: SummarizeContext): Promise<SummarySession>;
}

export type ExecutorSource = "builtin" | "global" | "local";

const executors = new Map<string, { executor: StepExecutor; source: ExecutorSource; origin?: string }>();

export function registerExecutor(executor: StepExecutor, source: ExecutorSource, origin?: string): { overridden?: { source: ExecutorSource; origin?: string } } {
  const previous = executors.get(executor.type);
  executors.set(executor.type, { executor, source, origin });
  return previous ? { overridden: { source: previous.source, origin: previous.origin } } : {};
}

export function clearExecutors(): void {
  executors.clear();
}

export function getExecutor(type: string): StepExecutor | undefined {
  return executors.get(type)?.executor;
}

export function listExecutors(): Array<{ type: string; source: ExecutorSource; origin?: string }> {
  return [...executors.entries()].map(([type, entry]) => ({ type, source: entry.source, origin: entry.origin }));
}

export function isValidExecutor(value: any): value is StepExecutor {
  return !!value
    && typeof value === "object"
    && typeof value.type === "string"
    && value.type.trim().length > 0
    && typeof value.execute === "function"
    && (value.validate === undefined || typeof value.validate === "function")
    && (value.resolve === undefined || typeof value.resolve === "function")
    && (value.report === undefined || typeof value.report === "function")
    && (value.validateSummaryConfig === undefined || typeof value.validateSummaryConfig === "function")
    && (value.summarize === undefined || typeof value.summarize === "function");
}

export function isContainerType(type: string): boolean {
  return executors.get(type)?.executor.container === true;
}
