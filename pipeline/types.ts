export type PipelineStep =
  | PromptStep
  | LoopStep
  | PythonStep
  | BashStep
  | WaitStep
  | CustomStep;

export interface CustomStep {
  id: string;
  type: string;
  input?: string;
  inputEscapeCondition?: string;
  async?: boolean;
  persistOnFailure?: boolean;
  [key: string]: any;
}

export interface PromptStep {
  id: string;
  type: "prompt";
  path: string;
  input?: string;
  inputEscapeCondition?: string;
  append?: string | string[];
  prepend?: string | string[];
  tools?: string[];
  retry?: number;
  validator?: string;
  model?: string;      // "provider/model-id" override; falls back to the session's default model when absent
  effort?: string;     // pi thinking level for this step; falls back to the session's defaultThinkingLevel when absent
  async?: boolean;
  persistOnFailure?: boolean;
}

export interface LoopStep {
  id: string;
  type: "loop";
  max: number;
  input?: string;
  inputEscapeCondition?: string;
  outputEscapeCondition: Record<string, string>;
  children: PipelineStep[];
  summary?: LoopSummaryConfig;
  isolated?: boolean;
  greedy?: boolean;
  async?: boolean;
  persistOnFailure?: boolean;
}

export interface LoopSummaryConfig {
  type?: string;
  path?: string;
  validator?: string;
  wordLimit?: number;
  [key: string]: any;
}

export interface PythonStep {
  id: string;
  type: "python";
  command: string;     // The python executable (e.g., "python", "python3")
  file: string;        // Resolved absolute path of the script set during validation
  args?: string[];     // Optional additional arguments
  input?: string;
  inputEscapeCondition?: string;
  timeout?: number;
  async?: boolean;
  persistOnFailure?: boolean;
}

export interface BashStep {
  id: string;
  type: "bash";
  command: string;     // The bash executable or inline command (e.g., "bash", "sh", or script path)
  args?: string[];     // Optional additional arguments
  input?: string;
  inputEscapeCondition?: string;
  timeout?: number;
  async?: boolean;
  persistOnFailure?: boolean;
}

export interface WaitStep {
  id: string;
  type: "wait";
}

export interface VariableValue {
  [key: string]: string;
}

export type EscapedReason = true | { reason: string; promptUsed: string };

export interface PromptCallResult {
  stepId: string;
  output?: string;
  escaped?: EscapedReason;
  promptUsed: string;
  selectedPrompt?: string;
  tokenInput?: number;
  tokenOutput?: number;
  timestamp: number;
}

export interface PythonCallResult {
  stepId: string;
  file?: string;
  command: string;
  args?: string[];
  output: string;
  exitCode: number;
  escaped?: true | { reason: string };
  timedOut?: boolean;
  inputResolutions?: Array<{ original: string; resolved: string }>;
  timestamp: number;
}

export interface BashCallResult {
  stepId: string;
  command: string;
  args?: string[];
  output: string;
  exitCode: number;
  escaped?: true | { reason: string };
  timedOut?: boolean;
  inputResolutions?: Array<{ original: string; resolved: string }>;
  timestamp: number;
}

export interface LoopIterationResult {
  stepId: string;
  iterations: number;
  timestamp: number;
  stoppedBecause: "max_iterations_reached" | "output_escape_condition_met" | "input_escape_condition_met" | "child_step_failed";
  input?: string;
  inputResolutions?: Array<{ original: string; resolved: string }>;
  childrenResults: ExecutionStepResult[];
  failed?: boolean;
  failReason?: string;
  summary?: string;
}

export interface VariableResolution {
  original: string;
  resolved: string;
  variablesUsed: Array<{ id: string; type: string }>;
}

export interface PromptExecutionResult extends Omit<PromptCallResult, 'output'> {
  output?: string;
  escaped?: EscapedReason;
  variableResolutions: VariableResolution[];
  modelFailed?: boolean;
  validatorFailed?: boolean;
}

export interface LoopExecutionResult extends LoopIterationResult {
  childrenResults: (PromptExecutionResult | PythonCallResult | BashCallResult | LoopExecutionResult)[];
}

export interface CustomExecutionResult {
  stepId: string;
  stepType?: string;
  output?: string;
  escaped?: true | { reason: string };
  failed?: boolean;
  failReason?: string;
  timestamp: number;
  [key: string]: any;
}

export type ExecutionStepResult =
  | PromptExecutionResult
  | PythonCallResult
  | BashCallResult
  | LoopExecutionResult
  | CustomExecutionResult;

export interface PipelineExecutionResult {
  pipelinePath: string;
  steps: ExecutionStepResult[];
  totalDurationMs: number;
  startTime: number;
  endTime: number;
  failed?: boolean;
  failReason?: string;
}
