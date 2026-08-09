# Pipeliner Extension

A pi extension for executing pipelines defined as JSON files. Pipelines chain together prompt steps, python/bash scripts, and loop constructs to automate complex LLM workflows.

## Extension Structure

```
pipeliner/
├── index.ts              # Entry point - registers the /pipe command
├── pipeline/             # Pipeline parsing and types
│   ├── types.ts          # TypeScript interfaces for pipeline steps
│   └── parser.ts         # JSON parsing and validation logic
├── executor/             # Step execution logic
│   ├── prompt.ts         # Prompt step execution with isolated sessions
│   ├── loop.ts           # Loop step execution
│   ├── python.ts         # Python script execution
│   ├── bash.ts           # Bash script execution
│   └── executor.ts       # Main orchestration
├── tests/
│   ├── parser.test.ts        # parsePipeline function
│   ├── validation.test.ts    # validatePipeline and file resolution
│   ├── variables.test.ts     # Variable extraction and replacement logic
│   ├── debug-logger.test.ts  # Debug log writing behavior
│   ├── utils.test.ts         # findPipelineFile search order logic
│   └── report-generator.test.ts# Report output formatting
└── reporter/             # Report generation
    └── report.ts         # Final output formatting
```

## Testing

Run all tests from the pipeliner root directory:

```bash
cd .pi/extensions/pipeliner && bash run-tests.sh
```

This auto-finds and runs every `*.test.ts` file under `tests/`. Each test uses native Node.js assertions — no framework setup needed. Tests exit with code 1 on failure, 0 on success.

## Usage

Register a command `/pipe` that receives arguments:
- Optional `--debug` flag can be passed before the filename
- First argument: the name of a JSON file (without `.json` extension). Searched in this order:
  1. `{project-root}/.pi/pipelines/`
  2. `~/.pi/agent/pipelines/`
  3. `{extension-folder}/pipelines/`
- Remaining arguments: optional custom user prompt text to use as `{user:prompt}` variable

Example: `/pipe test_pipeline hello world`

**Debug Mode:**
When `--debug` flag is present, the extension writes a detailed debug log file to `.pi/logs/pipeliner-debug-{timestamp}.log` in your project root. The log contains:
- Pipeline file path and user prompt at startup
- Full configuration for every step (prompt paths, python/bash commands and args, loop settings)
- The resolved model for every prompt step, whether it's the session default or a step-level `model` override:
  ```
  Prompt "backend_development" model: anthropic/claude-sonnet-5 [override]
  Prompt "backend_review" model: lmstudio/default_model [default]
  ```
- Complete resolved prompts (with all variable substitutions applied) before sending to the model
- Complete model output from every prompt step
- Every tool call made within a prompt step, with name, arguments, result, and error flag (truncated to 300 chars each):
  ```
    [tool] → read_file({"path":"my_project/..."})
    [tool] ← read_file {"content":[{"type":"text","text":"..."}]}
    [tool] → bash({"command":"git diff HEAD"})
    [tool] ← bash [error] {"content":[{"type":"text","text":"fatal: ..."}]}
  ```
- Full stdout/stderr capture from every python/bash execution in real-time
- Loop iteration details with child step outputs at each iteration
- Variable assignments after each step completes
- Execution timing information
- When summarization is enabled on a loop (via `summarize: true` or `summaryPromptPath`), after each iteration summary call:
  ```
  Summary call for loop "dev_loop" iteration 2:
    prompt sent (N chars): ...
    model response (N chars): ...
    stored at key: dev_loop:output
  ```
  On summary model failure:
  ```
    WARNING: summary model call failed — {dev_loop:output} unchanged
  ```

The final report displayed by `/pipe` also includes a link to the debug log file path.

## Pipeline Structure

### Prompt Step

```json
{
    "id": "prompt-name",
    "type": "prompt",
    "path": "<prompt-name.md>",
    "model": "anthropic/claude-sonnet-5",
    "tools": ["read", "grep", "find", "ls"],
    "append": [
        "{developer:output}",
        "Review the code"
    ],
    "prepend": [
        "{planner:output}",
        "Do this task"
    ]
}
```

- `path` is the prompt filename (e.g., `"hello.md"`)
- **`tools`** *(optional)* — An allowlist of tool names available to the model session. When omitted, the session has full access to all default tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`). When provided, **only** the listed tools are enabled — this is enforced at the SDK level, not just as a prompt hint. Use this to prevent agents from making unintended file modifications.
  - Common tool names: `"read"`, `"write"`, `"edit"`, `"bash"`, `"grep"`, `"find"`, `"ls"`
  - Read-only preset: `["read", "grep", "find", "ls"]`
  - Empty array (`[]`) is valid and means no tools are available to the model
  - Each entry must be a non-empty, non-whitespace string
  - The tool list is also injected into the prompt frontmatter text so the model is explicitly aware of what tools it has
- **`append`** and **`prepend`** *(optional)* — Text to attach after or before the prompt file content. Accept either a **string** or an **array of strings**:
  - **Array form** *(preferred)* — each element is joined with `\n` before variable resolution. Keep each logical piece (a section header, a variable reference, a label) as its own element. Empty arrays and empty string elements are rejected at parse time.
  - **String form** — the entire value is resolved as-is. Use `{new:line}` inside the string to insert newlines.
  - Variables are resolved in both forms. See [Variable Replacement Options](#variable-replacement-options).
- **`input`** *(optional)* — A standalone string resolved using variable references. Used exclusively to check the `inputEscapeCondition` before the prompt runs. Does not appear in the assembled prompt.
- **`inputEscapeCondition`** *(optional)* — Requires `input`. Skips the step if the resolved `input` contains this substring. Runs before the prompt is assembled.
  - ⚠️ Must be a non-empty, non-whitespace string. Empty values are rejected at parse time.
  - When escaped: `promptUsed` contains the raw resolved input
- **`retry`** *(optional, positive integer, default `3`)* — Maximum number of retry attempts when the model returns no response (`modelFailed`). `retry: 3` means up to 4 total attempts (1 original + 3 retries). When absent, defaults to `3`. Each retry waits 1 second before sending the identical prompt to a fresh isolated session. If all attempts fail, the step is marked `modelFailed` and the pipeline stops.
  - ⚠️ Must be a positive integer when present. `0`, negatives, floats, and strings are rejected at parse time.
  - Context limit handling is automatic: the SDK compacts the session context on overflow and retries the turn transparently — no configuration needed.
- **`model`** *(optional, string)* — Overrides the model used for this step only, in `"provider/model-id"` form (e.g. `"anthropic/claude-sonnet-5"`). When absent, the step uses the default model of the running `pi` session. Resolved via the session's model registry, so it uses the same `auth.json`/env-var credentials as the interactive session — no separate authentication needed. If the model isn't found in the catalog, or no credentials are configured for it, the step fails immediately (`modelFailed`), same as a step with no model response.
  - ⚠️ Must be a non-empty string containing exactly one `/` separating provider and model id. Rejected at parse time otherwise.
- **`validator`** *(optional, string)* — Path to a bash script that validates the model's output. Resolved using the standard script search order (project scripts → home scripts → extension scripts). After each model response, the script is run with the output piped to its stdin. If the script exits `0`, the step succeeds. If it exits non-zero, its stdout is sent back to the same session as a new user message and the model must respond again — up to **10 attempts** total. If all 10 fail, the step is marked `validatorFailed` and the pipeline stops immediately.
  - The validator runs within the **same session** (continued conversation) — the model retains full context of its previous response and the validator's feedback.
  - ⚠️ Must be a non-empty string when present. Empty values are rejected at parse time.
  - ⚠️ The script file must exist at validation time. Non-existent paths are reported as a validation error before execution begins.
  - Scripts are searched in this order: `{project-root}/.pi/scripts/`, `~/.pi/scripts/`, `{extension-folder}/scripts/`
- Prompts are searched in this order:
  1. `{project-root}/.pi/prompts/{path}`
  2. `~/.pi/prompts/{path}`
  3. `{extension-folder}/prompts/{path}`

### Loop Step

```json
{
    "id": "loop-name",
    "type": "loop",
    "max": <number>,
    "input": "{step-id:output}",
    "inputEscapeCondition": "<substring-to-skip-entire-loop>",
    "outputEscapeCondition": {
        "<child-step-id>": "<exact-substring-that-step-must-output>"
    },
    "summaryWordLimit": 300,
    "summaryPromptPath": "my-summary-prompt.md",
    "children": [array-of-steps]
}
```

- `max`: Maximum number of iterations. If this limit is reached without the loop exiting via an escape condition, the **pipeline fails immediately** — execution does not continue to the next step. This is the same behaviour as a prompt step returning no response.
- **`input`** *(optional)* — A string resolved at the start of each iteration using variable references. Used to check the `inputEscapeCondition`. Unresolved variables resolve to empty strings.
  - Example: `"input": "{planner:output}"`
- **`inputEscapeCondition`** *(optional)* — When combined with `input`, checks if this exact substring appears in the resolved input. If found, the **entire loop stops immediately** — no children run and no further iterations are attempted. Execution continues with the next pipeline step.
  - ⚠️ Must be a non-empty, non-whitespace string. Empty values are rejected at parse time — an empty condition would match every input, silently stopping the loop on iteration 1.
  - Stopped loop appears with `stoppedBecause: "input_escape_condition_met"` in reports
- **`outputEscapeCondition`**: An object mapping direct child step IDs to the substrings those steps must output. **All** entries must be satisfied simultaneously in the **same iteration** for the loop to exit.
  - Evaluation happens at the **end of each iteration**, after all children have completed — never mid-iteration.
  - Each key must be a direct child step ID of this loop (validated at parse time; unrecognised keys are a parse error).
  - Each value must be a non-empty, non-whitespace string (validated at parse time).
  - If a child was skipped this iteration (its `inputEscapeCondition` fired, producing `""`), its condition is automatically not met — `"".includes(marker)` is `false` for any non-empty marker.
  - ⚠️ Must have at least one entry. Empty objects `{}` are rejected at parse time.
  - Example: `{ "reviewer": "{{APPROVED}}" }` — exits when the `reviewer` child's output contains `{{APPROVED}}`.
  - Example (multi-key): `{ "plan_review": "{{OK}}", "security_check": "{{SAFE}}" }` — exits only when **both** conditions are met in the same iteration.
- `children`: Array of steps to execute each iteration. Supports **prompt**, **python**, **bash**, and **loop** (nested) step types.
- **`summarize`** *(optional, boolean)* — When `true`, makes an additional model call at the end of each iteration to produce a merged summary of all child outputs plus the previous summary. **Implied `true` when `summaryPromptPath` is set** — you do not need to specify both. When `false` or absent with no `summaryPromptPath`, no summary is generated and `{loopId:output}` is never set.
- **`summaryWordLimit`** *(optional, positive integer, default `300`)* — Word budget hint passed to the summary model. Must be a positive integer; `0`, negatives, floats, and strings are rejected at parse time.
- **`summaryPromptPath`** *(optional, string ending with `.md`)* — Path to a custom summary system prompt, resolved using the standard prompt search order. When absent, a built-in prompt is used. File existence is validated at pipeline validation time. **Setting this field implies summarization is enabled** — `summarize: true` is not required alongside it.
- **Downstream variable behavior**: When summarization is enabled (via `summarize: true` or `summaryPromptPath`), a loop exposes `{loopId:output}` as the running merged summary after each iteration. Available to children in the **next** iteration and to all steps **after** the loop. When neither is set, `{loopId:output}` resolves to empty string.

| When | `{loopId:output}` value |
|------|------------------------|
| Before loop starts | Unset (resolves to empty string) |
| During iteration N children | Previous iteration's summary (or empty on iteration 1) |
| After iteration N summary call | This iteration's merged summary |
| During iteration N+1 children | Iteration N's merged summary |
| After loop exits | Final merged summary from the last summarised iteration |

#### Nested Loops

A loop step can appear inside another loop's `children`. The variable naming for nested steps follows the full parent path:

```
{outerLoopId:innerLoopId:childStepId:output}   — child step output
{outerLoopId:innerLoopId:output}               — inner loop running summary
{outerLoopId:output}                           — outer loop running summary
```

Example structure with a nested loop:
```json
{
    "id": "outer",
    "type": "loop",
    "max": 10,
    "outputEscapeCondition": { "finaliser": "{{DONE}}" },
    "children": [
        {
            "id": "inner",
            "type": "loop",
            "max": 3,
            "outputEscapeCondition": { "reviewer": "{{APPROVED}}" },
            "children": [
                { "id": "worker", "type": "prompt", "path": "worker.md" },
                {
                    "id": "reviewer",
                    "type": "prompt",
                    "path": "reviewer.md",
                    "append": ["{outer:inner:worker:output}"]
                }
            ]
        },
        {
            "id": "finaliser",
            "type": "prompt",
            "path": "finaliser.md",
            "append": ["{outer:inner:worker:output}"]
        }
    ]
}
```

**Loop input escape condition example:**
```json
{
    "id": "my-loop",
    "type": "loop",
    "max": 5,
    "input": "{planner:output}",
    "inputEscapeCondition": "{{NOTHING TO DO}}",
    "outputEscapeCondition": { "reviewer": "{{APPROVED}}" },
    "children": [
        { "id": "developer", "type": "prompt", "path": "developer.md" },
        { "id": "reviewer",  "type": "prompt", "path": "reviewer.md"  }
    ]
}
```
If the resolved `{planner:output}` contains `{{NOTHING TO DO}}`, the **entire loop stops** — both developer and reviewer are bypassed for that iteration and all remaining iterations are cancelled. Execution continues with the next step after the loop.

### Python Step

```json
{
    "id": "python-name",
    "type": "python",
    "command": "<executable>",
    "file": "<script-path>",
    "args": ["<arg1>", "<arg2>"],
    "timeout": 120
}
```

- `command` is the Python executable to use (e.g., `"python3"`, `"python"`)
- `file` is the Python script file path — resolved through the search order below and set during validation
- `args` is an optional array of arguments to pass to the script
- Executed via `<command> <file> [args...]`
- **Variable resolution**: All entries in `args` support variable references, resolved at execution time
- **`timeout`** *(optional)* — Maximum execution time in seconds. Must be a positive integer. Defaults to `120`. If exceeded, the script is killed and the step is marked as timed out.
- **`input`** *(optional)* — Resolved separately from `args`; used only for `inputEscapeCondition` checking.
- **`inputEscapeCondition`** *(optional)* — Skips the entire step if the resolved `input` contains this substring.
  - ⚠️ Must be a non-empty, non-whitespace string. Empty values are rejected at parse time.

### Bash Step

```json
{
    "id": "bash-name",
    "type": "bash",
    "command": "<executable-or-script>",
    "args": ["<arg1>", "<arg2>"],
    "timeout": 120
}
```

- `command` is the bash executable or script path (e.g., `"bash"`, `"hello.sh"`, or a resolved script path)
- Executed via shell (`shell: true`) with optional args
- **Variable resolution**: All entries in `args` support variable references, resolved at execution time
- **`timeout`** *(optional)* — Maximum execution time in seconds. Must be a positive integer. Defaults to `120`.
- **`input`** *(optional)* — Resolved separately from `args`; used only for `inputEscapeCondition` checking.
- **`inputEscapeCondition`** *(optional)* — Skips the entire step if the resolved `input` contains this substring.
  - ⚠️ Must be a non-empty, non-whitespace string. Empty values are rejected at parse time.

## Variable Replacement Options

Pipeline steps support variable replacement using the syntax `{variable-name}`. Variables are resolved at execution time.

### Special Placeholders

| Placeholder | Resolves To | Description |
|-------------|------------|-------------|
| **`{new:line}`** | newline character (`\n`) | Inserts a line break inside a string value. When using array `append`/`prepend`, prefer splitting into separate elements instead. |

### Supported Variables

| Variable | Syntax | Source | Notes |
|----------|--------|--------|-------|
| User prompt | `{user:prompt}` | Text passed after pipeline name in `/pipe` command | Empty if no user argument given. |
| Step output | `{<step-id>:output}` | Output from any previously executed step | Resolves to empty string if the step hasn't run yet. |
| Scoped step output | `{<loopId>:<stepId>:output}` | Output of a step inside a loop, referenced from outside | Use the full parent path for nested steps: `{outer:inner:step:output}`. |
| Loop running summary | `{<loopId>:output}` | Running merged summary when `summarize: true` | Empty when `summarize` is absent or `false`. For nested loops: `{outerLoop:innerLoop:output}`. |
| Project path | `{project:path}` | Absolute path of the project root | Resolves via `process.cwd()`. |
| AGENTS.md content | `{agents_md:prompt}` | Full text of `{project-root}/AGENTS.md` | Empty if file does not exist. Resolved in `append`/`prepend` fields (Prompt steps) and in `input` fields (all step types). |

### Where Variables Can Be Used

| Step Type | Field(s) | Notes |
|-----------|----------|-------|
| **Prompt** | `append`, `prepend`, `input` | `append`/`prepend`: string or array of strings, joined with `\n` before resolution. `input`: resolved and checked against `inputEscapeCondition` only. |
| **Python** | Every entry in `args`, `input` | `command` is NOT resolved — use a static executable path. `input`: resolved and checked against `inputEscapeCondition` only; not passed to the script. |
| **Bash** | Every entry in `args`, `input` | Resolved at execution time before the command runs. `input`: resolved and checked against `inputEscapeCondition` only; not passed to the shell. |

### Unresolved Variables

When a variable reference cannot be resolved, it is replaced with an **empty string** — no error or pipeline failure occurs.

- `{nonexistent-step:output}` → `""` (no step with that id)
- Step output referenced before the step has run → `""`
- Typo in variable name → `""`

In **debug mode** (`--debug`), each variable resolution is logged:
```
Variable resolutions for step "reviewer":
    {developer:output} → "{\"some code..."
    {future-step:output} → "" (unresolved)
```

### Examples

Array `append` — preferred form, each piece on its own element:
```json
{
  "id": "reviewer",
  "type": "prompt",
  "path": "reviewer.md",
  "append": [
    "# Plan",
    "{planner:output}",
    "# Developer output",
    "{dev_loop:developer:output}",
    "# History (if any)",
    "{dev_loop:output}"
  ]
}
```

String `append` with `{new:line}` — equivalent legacy form:
```json
{
  "id": "reviewer",
  "type": "prompt",
  "path": "reviewer.md",
  "append": "# Plan{new:line}{planner:output}{new:line}# Developer output{new:line}{dev_loop:developer:output}"
}
```

Python step with variable args:
```json
{
  "id": "run-python",
  "type": "python",
  "command": "python3",
  "file": "process.py",
  "args": ["{analysis:output}"]
}
```

Bash step with variable args:
```json
{
  "id": "run-bash",
  "type": "bash",
  "command": "hello.sh",
  "args": ["{deploy:output}"]
}
```

## Prompt Context Rules

Each prompt (`"type": "prompt"`) runs with **clean context**:
- Loads the prompt file content from the resolved path
- Prepends `prepend` text (if set) before the file content
- Appends `append` text (if set) after the file content
- Does NOT include any previous conversation history or session state (uses isolated in-memory sessions)
- AGENTS.md content is available via `{agents_md:prompt}` in `append`/`prepend` fields and in the `input` field of any step type

## Execution Rules

1. **Prompt type**: Resolve variables in `prepend`/`append`, assemble `[prepend + content + append]`, send to model.
   - **Skip behavior**: When `inputEscapeCondition` is set (requires `input`), the resolved `input` is checked before assembly; if it contains the escape substring, the step is skipped.
   - **Model failure**: If the model returns no text, the step first attempts in-session recovery before retrying:
     - `stopReason=length` (token limit reached mid-response): sends up to 10 continuations to the same session
     - `stopReason=stop` with non-zero output tokens (thinking-only output, e.g. Qwen3 generating `reasoning_content` but no text): sends one continuation to the same session
     If recovery fails or does not apply, the step retries with a fresh isolated session (default 3 retries, 4 total attempts). If all attempts fail, the step is marked `FAILED` and the pipeline stops. Surfaced in the UI, status bar, final report, and debug log.
   - **Validator**: If `validator` is set, the script runs after each model response. On failure, the script's stdout is sent as a new user message in the same session. Up to 10 validator attempts total. If all fail, the step is marked `FAILED` and the pipeline stops.
2. **Loop type**: At the start of each iteration, resolve `input` and check `inputEscapeCondition`. If matched, the entire loop stops. Otherwise run all children in order. After all children complete, check if all `outputEscapeCondition` entries are satisfied simultaneously. If so, the loop exits. If `max` iterations complete without the condition being met, the pipeline fails.
3. **Python type**: Resolve `input`, check `inputEscapeCondition` (if set). Then execute script via spawn, capturing stdout and stderr.
4. **Bash type**: Resolve `input`, check `inputEscapeCondition` (if set). Then execute command via shell, capturing stdout and stderr.
5. Children run in declaration order each iteration.
6. Variable resolution happens at execution time.

## Validation (BEFORE Execution)

When `/pipe` is invoked, the pipeline is validated:

1. JSON syntax is valid and parses correctly
2. Pipeline is a non-empty array of steps
3. Each step has correct structure:
   - **Prompt**: must have `id`, `type: "prompt"`, `path`
     - `append` and `prepend`: if present, must be a non-empty string or a non-empty array of non-empty strings
     - `tools`: if present, must be an array of strings (empty array is valid; each entry must be non-empty)
     - `append`, `prepend`, and `input` are validated for unknown variable references
     - `validator`: if present, must be a non-empty string resolving to an existing script file
   - **Loop**: must have `id`, `type: "loop"`, `max` (positive integer), `outputEscapeCondition` (non-empty object mapping child step IDs to non-empty substrings), `children` (non-empty array)
     - `children` may contain prompt, python, bash, or nested loop steps — all validated recursively
     - All `append`/`prepend`/`input` fields on child prompt steps follow the same rules as top-level prompt steps
   - **Python**: must have `id`, `type: "python"`, `command`, `file`; optional `args`, `input`, `inputEscapeCondition`, `timeout`
     - `timeout` must be a positive integer
   - **Bash**: must have `id`, `type: "bash"`, `command`; optional `args`, `input`, `inputEscapeCondition`, `timeout`
     - `timeout` must be a positive integer
4. All `id` values must be unique **within the same scope** (sibling steps only). Different scopes (top-level vs. loop children, or children of different loops) may reuse ids.
5. Prompt file paths must resolve to existing `.md` files (searched in: project prompts → home prompts → extension prompts)
6. Python `file` paths must resolve to existing scripts (searched in: project scripts → home scripts → extension scripts)
7. Bash `command`: if it looks like a script path, resolved using the same search order as Python

If validation fails, execution stops and all errors are reported.

## Variable Resolution Rules

During execution:

1. For each variable-supporting field, parse `{id:type}` patterns and resolve them in a single pass
2. For `append`/`prepend` arrays, elements are joined with `\n` first, then the resulting string is resolved
3. Built-in placeholders resolved in every context:
   - `{new:line}` → `\n`
   - `{user:prompt}` → user-supplied text from the `/pipe` command
   - `{project:path}` → absolute filesystem path of the project root
   - `{agents_md:prompt}` → full content of `{project-root}/AGENTS.md` (empty if absent; available in `append`/`prepend` and in `input` fields on all step types)
4. Step output variables (`{step-id:output}`) use actual outputs from already-executed steps
5. Variables referencing a step that hasn't run yet resolve to empty string
6. Unknown step IDs **fail validation** before execution
7. Scoped references for nested steps use the full parent path: `{outerLoop:innerLoop:step:output}`

## Final Output

After successful validation and execution, a comprehensive structured report is produced containing:
- Pipeline file path and name used
- All prompt outputs with their IDs and prompts used (after variable resolution)
- All python/bash outputs (stdout/stderr combined) with script and args
- Loop iteration details (iteration count, why it stopped, running summary if `summarize: true`)
- Variable resolution details for each prompt step
- Execution timing/timestamps and token input/output stats for each prompt run
- Skipped steps: SKIPPED status, escaped flag, and matched condition text
- Loop iterations skipped by input escape condition: resolved input that triggered the skip
- **Failed pipeline**: `*** PIPELINE FAILED ***` banner, failed step labeled `Prompt Step (FAILED)`, `Status: FAILED — no response from model`

## Critical Rules

- Read pi SDK documentation for proper extension setup before implementing
- Follow existing patterns in other extensions if they exist
- An example pipeline JSON is already defined at `pipeliner/pipelines/test_pipeline.example.json`
- This should be a dynamic extension that doesn't need to know the internal workings of steps — it simply parses the pipeline JSON and executes steps according to their type
