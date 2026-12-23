# Pipeliner Extension

A pi extension for executing pipelines defined as JSON files. Pipelines chain together prompt steps, python/bash scripts, loop constructs and any custom step type provided by an [executor plugin](#executor-plugins) to automate complex LLM workflows.

## Extension Structure

```
pipeliner/
├── index.ts              # Entry point - registers the /pipe command, loads executor plugins
├── utils.ts              # Pipeline file search order (findPipelineFile), duration formatting (formatDuration)
├── debug-logger.ts       # --debug log file writer; holds an async step's lines until it finishes; routes a callback's lines to its own file
├── pipeline/             # Pipeline parsing and types
│   ├── types.ts          # TypeScript interfaces for pipeline steps and results
│   ├── parser.ts         # JSON parsing and validation, delegates per-type checks to executors
│   └── helpers.ts        # Shared validation helpers, prompt/script path resolution, variable extraction
├── executor/             # Step execution logic
│   ├── registry.ts       # Executor contract (StepExecutor) and the type -> executor registry
│   ├── loader.ts         # Autoloads executor plugins from ~/.pi/extensions and ./.pi/extensions
│   ├── plugin-api.ts     # Helpers handed to plugins as ctx.helpers
│   ├── builtin/          # Executor definitions of the built-in types (validate / resolve / execute)
│   │   ├── index.ts      # Registers the built-ins
│   │   ├── prompt.ts     # "prompt" type
│   │   ├── prompt-summary.ts # "prompt" type's loop summarizer (summary hooks)
│   │   ├── model.ts      # "provider/model-id" resolution against pi's model registry
│   │   ├── python.ts     # "python" type
│   │   ├── bash.ts       # "bash" type
│   │   ├── loop.ts       # "loop" type
│   │   └── wait.ts       # "wait" type
│   ├── prompt.ts         # Prompt step engine: isolated sessions, retries, validator loop, prompt assembly
│   ├── loop.ts           # Loop engine: iterations, async children, escape conditions, summaries
│   ├── greedy-order.ts   # Greedy loop child order: escape children that missed run first
│   ├── async-steps.ts    # Async step scheduler: background runs, reference, wait-step and greedy first-group waits, end wait
│   ├── run-state.ts      # Failed run state: saves persistOnFailure outputs, restores them on the next run with the same prompt
│   ├── running-steps.ts  # Running steps line: running steps and summarizers with path and elapsed time
│   ├── usage-tracker.ts  # Token usage: per-session debug lines, per-pipeline grand totals, per-model totals of the run
│   ├── session-usage.ts  # Records every model request of a pi session into the usage tracker
│   ├── loop-summary-utils.ts # Loop summary prompt builder, default summary type
│   ├── python.ts         # Python script execution
│   ├── bash.ts           # Bash script execution
│   └── executor.ts       # Main orchestration (executePipeline / executeStep)
├── reporter/             # Report generation
│   └── report.ts         # Final output formatting
├── pipelines/            # Fallback pipelines (simple_test.json)
├── prompts/              # Fallback prompts (hello.md, bye.md)
├── scripts/              # Fallback scripts (hello.sh, hello.py)
├── run-tests.sh          # Runs every tests/*.test.ts
└── tests/                # Test files, mocks/ (pi SDK mock + loader hooks) and *.loader markers
```

## Testing

Run all tests from the pipeliner root directory:

```bash
bash ~/.pi/agent/extensions/pipeliner/run-tests.sh
```

This auto-finds and runs every `*.test.ts` file under `tests/`. Each test uses native Node.js assertions — no framework setup needed. Tests exit with code 1 on failure, 0 on success.

A test that imports source files depending on the pi SDK (`@earendil-works/pi-coding-agent`) or that uses top-level `await` needs a companion marker file with the same name and a `.loader` extension (e.g. `executor-contract.loader` next to `executor-contract.test.ts`). Such tests run through `node --experimental-loader tests/mocks/hooks.mjs --experimental-strip-types`, which swaps the SDK for `tests/mocks/pi-coding-agent-mock.mjs`; all other tests run through `tsx`.

The tests for executor plugins and the pi tool bridge of the `claude` step live with the plugin: `cd ~/.pi/extensions/pipeliner-claude && bash run-tests.sh`. The tests of the `pipeline` step live with its plugin: `bash ~/.pi/extensions/pipeliner-pipeline/run-tests.sh`.

## Usage

Register a command `/pipe` that receives arguments:
- Optional `--debug` flag can be passed before the filename
- First argument: the name of a JSON file (without `.json` extension). Searched in this order:
  1. `{project-root}/.pi/pipelines/`
  2. `~/.pi/pipelines/`
  3. `{extension-folder}/pipelines/`
- Remaining arguments: optional custom user prompt text to use as `{user:prompt}` variable

Example: `/pipe test_pipeline hello world`

**Progress display:**
While a pipeline runs, a status line above the spinner lists every running step, sync or async, one per line, in start order, with its type, full path and time running so far. A running loop summary is listed too. Finished steps are removed:
```
Step "lint_review" (claude) – review_loop 1/20 -> lint_review – 2m 13s
Step "api_review" (claude) – review_loop 1/20 -> api_review – 41s
Summarizer (claude) – review_loop 1/20 -> summary – 12s
```
The spinner line shows the pipeline name:
```
⠋  Running pipeline: my_pipeline
```

**Debug Mode:**
When `--debug` flag is present, the extension writes a detailed debug log file to `.pi/logs/pipeliner-debug-{timestamp}-{pipeline name}.log` in your project root. The log contains:
- Pipeline file path and user prompt at startup
- The executor plugins that were loaded (type, global/local, file, and which earlier executor they override) and any plugin warnings
- Full configuration for every step (prompt paths, python/bash commands and args, loop settings)
- The resolved model for every prompt step, whether it's the session default or a step-level `model` override:
  ```
  Prompt "write_code" model: anthropic/claude-sonnet-5 [override]
  Prompt "review_code" model: lmstudio/default_model [default]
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
- For `claude` steps (see [Claude Step](#claude-step-plugin)): the same `[tool] → name(args)` / `[tool] ← name result` lines (truncated to 300 chars each), a `[session] result: ...` line with turns, token usage and cost, the validator loop, and the complete prompt and output
- [Token usage](#token-usage) of every session, when its step or loop summary ends
- Loop iteration details with child step outputs at each iteration
- Variable assignments after each step completes
- Total execution time in hours, minutes and seconds (e.g. `33m 2s`; zero hours/minutes omitted)
- [Token usage](#token-usage) grand total of the pipeline, nested pipelines included
- When a loop has a `summary` object, after each iteration summary call:
  ```
  Summary call for loop "dev_loop" iteration 2:
    prompt sent (N chars): ...
    model response (N chars): ...
    stored at key: dev_loop:output
  ```
  On summary model failure:
  ```
    [WARN] summary model call failed — {dev_loop:output} unchanged
  ```

The final report displayed by `/pipe` also includes a link to the debug log file path.

### Token Usage

Every model request of `prompt` steps, `claude` steps and loop summaries is counted, including retries, validator re-prompts, compactions and pi's cache warming. The final report ends with the totals per model, nested pipelines included, with or without `--debug`:
```
Token usage per model:
  claude-sonnet-5-5: uncached input=412, cached input=1830211, cache write 5m=0, cache write 1h=96120, output=20455
  openai/gpt-6-astra [prompts over 272000 tokens]: uncached input=301022, cached input=0, cache write 5m=0, cache write 1h=0, output=1902
  openai/gpt-6-astra: uncached input=90311, cached input=702118, cache write 5m=0, cache write 1h=0, output=8120
```
The debug log has the same counts per session and model:
```
  [usage] session <session id> claude-sonnet-5-5: uncached input=2, cached input=1703, cache write 5m=0, cache write 1h=6823, output=3
```
Every pipeline's debug log (with `--debug`, or of a `pipeline` step) ends with its grand total: each count summed over every model, then `total`, the sum of the five counts. It includes the pipelines its `pipeline` steps run, never the steps of the pipeline that runs it. It is the line after `PIPELINE EXECUTION END` (after `Total duration`) or `PIPELINE EXECUTION END (FAILED)`; a step that throws ends the run without it:
```
Token usage grand total: uncached input=301445, cached input=2532329, cache write 5m=0, cache write 1h=96120, output=30477, total=2960371
```
- The five counts never overlap: multiply each by its own price and add them up
- `cache write 5m` also holds the cache writes of providers that report no lifetime
- `[prompts over N tokens]`: requests whose prompt, cached tokens included, is above the length from which the model costs more. Prompt steps take N from the model's price tiers in pi's catalog
- `(incomplete: <reason>)`: some requests ended without final token counts, or their prompt length is unknown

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
- **`append`** and **`prepend`** *(optional)* — Text to attach after or before the prompt file content. When either is set, the prompt file content is appended to the system prompt and the resolved `prepend` then `append` text is sent as the user message; with neither, the prompt file content is the user message. Accept either a **string** or an **array of strings**:
  - **Array form** *(preferred)* — each element is joined with `\n` before variable resolution. Keep each logical piece (a section header, a variable reference, a label) as its own element. Empty arrays and empty string elements are rejected at parse time.
  - **String form** — the entire value is resolved as-is. Use `{new:line}` inside the string to insert newlines.
  - Variables are resolved in both forms. See [Variable Replacement Options](#variable-replacement-options).
- **`input`** *(optional)* — A standalone string resolved using variable references. Used exclusively to check the `inputEscapeCondition` before the prompt runs. Does not appear in the assembled prompt.
- **`inputEscapeCondition`** *(optional)* — Requires `input`. Skips the step if the resolved `input` contains this substring. Runs before the prompt is assembled.
  - ⚠️ Must be a non-empty, non-whitespace string. Empty values are rejected at parse time.
  - When escaped: `promptUsed` contains the raw resolved input
- **`retry`** *(optional, positive integer, default `3`)* — Maximum number of retry attempts when the model returns no response or the session throws an error, e.g. while a local model server is unreachable. `retry: 3` means up to 4 total attempts (1 original + 3 retries). When absent, defaults to `3`. The first retry waits 10 seconds and each further one twice as long (10, 20, 40 seconds by default) before sending the identical prompt to a fresh isolated session. If all attempts fail, the step is marked `modelFailed` and the pipeline stops.
  - ⚠️ Must be a positive integer when present. `0`, negatives, floats, and strings are rejected at parse time.
  - Context limit handling is automatic: the SDK compacts the session context on overflow and retries the turn transparently — no configuration needed.
- **`model`** *(optional, string)* — Overrides the model used for this step only, in `"provider/model-id"` form (e.g. `"anthropic/claude-sonnet-5"`). When absent, the step uses the default model of the running `pi` session. Resolved via the session's model registry, so it uses the same `auth.json`/env-var credentials as the interactive session — no separate authentication needed. If the model isn't found in the catalog, or no credentials are configured for it, the step fails immediately (`modelFailed`), same as a step with no model response.
  - ⚠️ Must be a non-empty string containing exactly one `/` separating provider and model id. Rejected at parse time otherwise.
- **`effort`** *(optional)* — pi thinking level for this step only: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. When absent, the session's default thinking level applies.
  - ⚠️ Must be one of the levels above. Rejected at parse time otherwise.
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
    "isolated": true,
    "greedy": true,
    "input": "{step-id:output}",
    "inputEscapeCondition": "<substring-to-skip-entire-loop>",
    "outputEscapeCondition": {
        "<child-step-id>": "<exact-substring-that-step-must-output>"
    },
    "summary": {
        "type": "prompt",
        "model": "provider/model-id",
        "effort": "low",
        "path": "my-summary-prompt.md",
        "validator": "validate-summary.sh",
        "wordLimit": 300
    },
    "children": [array-of-steps]
}
```

- `max`: Maximum number of iterations. If this limit is reached without the loop exiting via an escape condition, the **pipeline fails immediately** — execution does not continue to the next step. This is the same behaviour as a prompt step returning no response.
- **`isolated`** *(optional, boolean, default `false`)* — When `true`, every time the loop starts it deletes all variables stored under its scope: its children's outputs, the outputs of loops nested in it and its running summary (every `{loopId:...}` key, with the full parent path). Outputs then persist only across the iterations of one run of the loop, and stay readable to the steps after it until it starts again. Use it on a loop nested in another loop, so each run of the inner loop starts without the outputs and summary of its previous run.
  - ⚠️ Must be a boolean. Other values are rejected at parse time.
- **`greedy`** *(optional, boolean, default `false`)* — When `true`, an iteration ends as soon as an escape child (a child named in `outputEscapeCondition`) misses its condition:
  - Each escape child is checked when it finishes. On a miss, no further child starts; children already running finish (none is stopped); the `summary` still runs; the next iteration starts.
  - In the next iteration, the escape children that missed run first, in declaration order, in the slots of the escape children. The other escape children start only after every one of them finishes, and only if none misses again. If every escape child missed, they all run as declared.
  - Children not named in `outputEscapeCondition` (e.g. a developer) keep their place and are never moved.
  - At the end of an iteration, the output of every escape child that did not run is erased, so it stays readable for one iteration only. The `summary` keeps what it recorded.
  - Async escape children: in iteration 1, and for the escape children that start after the first group, all start together as declared; a miss among them stops none of the others.
  - The loop exits only in an iteration where every escape child ran and met its condition.
  - ⚠️ Must be a boolean. Other values are rejected at parse time.
- **`input`** *(optional)* — A string resolved at the start of each iteration using variable references. Used to check the `inputEscapeCondition`. Unresolved variables resolve to empty strings.
  - Example: `"input": "{planner:output}"`
- **`inputEscapeCondition`** *(optional)* — When combined with `input`, checks if this exact substring appears in the resolved input. If found, the **entire loop stops immediately** — no children run and no further iterations are attempted. Execution continues with the next pipeline step.
  - ⚠️ Must be a non-empty, non-whitespace string. Empty values are rejected at parse time — an empty condition would match every input, silently stopping the loop on iteration 1.
  - Stopped loop appears with `stoppedBecause: "input_escape_condition_met"` in reports
- **`outputEscapeCondition`**: An object mapping direct child step IDs to the substrings those steps must output. **All** entries must be satisfied simultaneously in the **same iteration** for the loop to exit.
  - Evaluation happens at the **end of each iteration**, after all children have completed — never mid-iteration, except for a `greedy` loop, which checks each escape child when it finishes.
  - Each key must be a direct child step ID of this loop (validated at parse time; unrecognised keys are a parse error).
  - Each value must be a non-empty, non-whitespace string (validated at parse time).
  - If a child was skipped this iteration (its `inputEscapeCondition` fired, producing `""`), its condition is automatically not met — `"".includes(marker)` is `false` for any non-empty marker.
  - ⚠️ Must have at least one entry. Empty objects `{}` are rejected at parse time.
  - Example: `{ "reviewer": "{{APPROVED}}" }` — exits when the `reviewer` child's output contains `{{APPROVED}}`.
  - Example (multi-key): `{ "plan_review": "{{OK}}", "security_check": "{{SAFE}}" }` — exits only when **both** conditions are met in the same iteration.
- `children`: Array of steps to execute each iteration. Supports **prompt**, **python**, **bash**, **wait**, **loop** (nested) and any step type provided by an [executor plugin](#executor-plugins).
- A child may set `async: true` to run in the background, and a `wait` child waits for the running async children. See [Async Steps](#async-steps) and [Wait Step](#wait-step).
- **`summary`** *(optional, object)* — When present, makes an additional model call at the end of each iteration to produce a merged summary of all child outputs plus the previous summary. When absent, no summary is generated and `{loopId:output}` is never set. `{}` enables it with every default. Fields:
  - **`type`** *(optional, string, default `prompt`)* — the executor that runs the summary: `prompt` (a pi session, built in), `claude` (the Claude Code CLI, see [Claude Step](#loop-summaries-with-claude)), or any [executor plugin](#summary-hooks) that implements `summarize`. A type without `summarize` (`python`, `bash`, `loop`, unknown types) is rejected at parse time
  - **`path`** *(optional, string ending with `.md`)* — custom summary system prompt, resolved using the standard prompt search order; frontmatter is stripped. Absent: a built-in prompt. File existence is checked at pipeline validation time
  - **`validator`** *(optional, non-empty string)* — script that validates each summary, resolved like a prompt step's `validator`. Receives the summary on stdin; exit `0` accepts it, otherwise its stdout is sent back to the **same summary session** as the next message, up to 10 attempts. If every attempt fails, the summary is discarded and `{loopId:output}` stays unchanged
  - **`wordLimit`** *(optional, positive integer, default `300`)* — word budget per step section, passed to the summary model. `0`, negatives, floats and strings are rejected at parse time
  - every other field belongs to the executor named by `type`, which validates it at parse time. For `prompt`:
    - **`model`** *(optional, `"provider/model-id"`)* — resolved against pi's model catalog and credentials like a prompt step's `model`; an unknown model or missing credentials makes the summary call fail. Absent: the pi session's model
    - **`effort`** *(optional)* — pi thinking level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Absent: pi's `defaultThinkingLevel`
  - the summary session has no tools. A call that throws or returns nothing is retried twice (3 attempts, 1 second apart); if all fail, `{loopId:output}` stays unchanged and the loop continues
- The old loop fields `summarize`, `summaryWordLimit`, `summaryPromptPath` and `summaryValidator` are rejected at parse time; move them into `summary` (`summaryPromptPath` → `path`, `summaryValidator` → `validator`, `summaryWordLimit` → `wordLimit`, `summarize: true` → `"summary": {}`)
- **Summary header**: the pipeliner prepends `Summary of iterations 1–N. Current iteration: N+1.` to the stored `{loopId:output}`, and strips it before passing the summary back to the next summary call.
- **Downstream variable behavior**: When `summary` is set, a loop exposes `{loopId:output}` as the running merged summary after each iteration. Available to children in the **next** iteration and to all steps **after** the loop. When it is absent, `{loopId:output}` resolves to empty string.

| When | `{loopId:output}` value |
|------|------------------------|
| Before loop starts | Unset (resolves to empty string) |
| During iteration N children | Previous iteration's summary (or empty on iteration 1) |
| After iteration N summary call | This iteration's merged summary |
| During iteration N+1 children | Iteration N's merged summary |
| After loop exits | Final merged summary from the last summarised iteration |
| Loop starts again (nested loop, `isolated: true`) | Unset (resolves to empty string) |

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

### Async Steps

Any step, top level or loop child, of any type, may set **`async`** *(optional, boolean, default `false`)*. Steps start top to bottom. A step without `async: true` starts only after the step before it finishes. A step with `async: true` starts and runs in the background; the pipeline (or loop) moves on at once. Example, with `s3`, `s4` and `s6` async:

```
s1 → s2 → s3 (background) + s4 (background) + s5 → s6 (background)
```

`s2` starts after `s1` finishes; `s3` after `s2`; `s3` and `s4` start together and keep running while `s5` runs; `s6` starts after `s5` finishes.

- **Waits for references**: before a step starts, it waits for every running async step of the same scope (the top level, or the same loop) that it references in any of its fields (`append`, `prepend`, `input`, `command`, `args`, nested children's fields…), as `{asyncStepId:output}` (in a loop `{loopId:asyncStepId:output}`) or any variable under the async step's scope (`{asyncStepId:...}`). It then reads that step's output from the current run. A reference to an async step that already finished does not wait.
- **Wait step**: a [wait step](#wait-step) waits for every running async step of its scope.
- **End**: every async step finishes before the pipeline ends; in a loop, every async child finishes before the `outputEscapeCondition` check, the `summary` call and the next iteration. Results, the report and the summary list steps in declaration order, not finish order.
- **Failure**: when a step fails (or throws), no further step starts; running async steps finish; then the pipeline (or loop) fails, or the error is rethrown, as it does without `async`. A step waiting on a failed async step does not start.
- **Debug log**: an async step's debug lines (its `Running:` line, prompt, tool calls, output and its variable update) are held and written as one block when it finishes, so parallel steps never mix in the log. Lines keep the time they were produced. The log also shows when an async step starts, when a step waits for one and the wait at the end.
- ⚠️ `async` must be a boolean. Other values are rejected at parse time. A wait step cannot be `async`.

```json
{
    "id": "review",
    "type": "loop",
    "max": 5,
    "outputEscapeCondition": { "logic_review": "{{APPROVED}}", "style_review": "{{APPROVED}}" },
    "children": [
        { "id": "developer", "type": "prompt", "path": "developer.md" },
        { "id": "logic_review", "type": "prompt", "path": "logic.md", "async": true },
        { "id": "style_review", "type": "prompt", "path": "style.md", "async": true },
        { "id": "notes", "type": "prompt", "path": "notes.md", "append": ["{review:logic_review:output}"] }
    ]
}
```

`logic_review` and `style_review` run together after `developer`; `notes` waits for `logic_review` only.

### Persist On Failure

Any step, top level or loop child, may set **`persistOnFailure`** *(optional, boolean, default `false`)*. When a run fails or throws, the pipeliner saves the output of every such step that has one to `.pi/state/<pipeline name>.json` under the working directory, with the user prompt. The next run of that pipeline with the same user prompt starts with those outputs set; every other variable starts unset, so cursors, loop summaries and other steps' outputs never carry over. A run that succeeds deletes the file. An `isolated` loop still clears its scope when it starts.
- ⚠️ `persistOnFailure` must be a boolean. Other values are rejected at parse time.

### Wait Step

```json
{ "id": "wait-name", "type": "wait" }
```

Top level or in a loop. Before it, every running async step of its scope (the top level, or the same loop) finishes; the step after it starts only then. With nothing running it passes at once. It has only `id` and `type` (any other field, `async` included, is rejected at parse time), sets no `{id:output}` variable and gets no section in a loop summary. It appears in the results and the report as `wait Step: <id>`. If a step it waits for fails, the pipeline (or loop) fails as described in [Async Steps](#async-steps).

## Executor Plugins

Every step type — `prompt`, `python`, `bash`, `loop` and `wait` included — is implemented by an **executor**. Executors are registered in a registry keyed by the step's `type`. The five built-in executors live in `executor/builtin/`; additional executors are plugins that are autoloaded every time `/pipe` runs, so a pipeline can use any step type a plugin provides.

### Where plugins are loaded from

| Order | Location | Source |
|-------|----------|--------|
| 1 | built-ins (`prompt`, `python`, `bash`, `loop`) | `builtin` |
| 2 | `~/.pi/extensions/pipeliner-*/` | `global` |
| 3 | `{project-root}/.pi/extensions/pipeliner-*/` | `local` |

- A later registration replaces an earlier one with the same `type`: **local overrides global, global overrides built-in**.
- Only directories whose name starts with `pipeliner-` are considered, so ordinary pi extensions in the same folders are never imported by the loader.
- The directory must contain `index.ts`, `index.js` or `index.mjs` (checked in that order). The executor is read from the named export `executor`, or the default export if that is itself an executor object.
- `{project-root}/.pi/extensions/` is also scanned by pi itself, which calls the default export of every extension there. A plugin that lives in a project should therefore also `export default function () {}` (a no-op) next to `export const executor`.
- Relative imports inside a plugin should use the real file extension (`./args.ts`) — this works both under pi's runtime and under plain Node.
- The registry is rebuilt on every `/pipe` run (built-ins first, then plugins), so a newly added or removed plugin directory takes effect on the next run. Node caches imported modules, so edits to a plugin file that was already loaded in the running pi session may need a restart of pi to take effect.
- A plugin that fails to import, or does not export a valid executor, is skipped. A warning is shown (and written to the debug log) and the run continues. A pipeline that uses its type then fails validation with `Invalid type in step ...` and the list of known types.
- In `--debug` mode the log lists every loaded plugin: `Executor plugin loaded: type "claude" [global] <file> (overrides ...)`.

### The executor contract

```ts
interface StepExecutor {
  type: string;                                   // the value of "type" in a pipeline step
  container?: boolean;                            // true if the step has "children" (like loop)
  waitsForAsync?: boolean;                        // true if every running async step of its scope must finish before it starts (like wait)
  validate?(step, ctx): string | null;            // parse-time structure check; return an error message or null
  resolve?(step, ctx): void;                      // validation-time check (files, variables); push to ctx.errors
  execute(step, ctx): Promise<StepResult>;        // run the step
  report?(result): string[];                      // lines for the final report
  validateSummaryConfig?(config, ctx): string | null;          // parse-time check of a loop's summary object
  summarize?(prompt, config, ctx): Promise<SummarySession>;   // run a loop summary
}
```

Only `type` and `execute` are required.

**`validate(step, ctx)`** runs from `parsePipeline`, for top-level steps and loop children. Return the first error message, or `null`. `ctx`:
- `ctx.loopId` — id of the enclosing loop, if the step is a loop child
- `ctx.validateChildren(children, loopId)` — validates child steps (for `container` executors)
- `ctx.helpers` — `validateVariableRefs`, `validateAppendOrPrepend(value, stepId, field, loopId?, stepLabel?)`, `validateModelField`, `resolvePromptPath`, `resolveScriptPath`, `extractVariables`

The core already checks, for every type, that `id` is a non-empty string, that `type` is registered, that ids are unique within their scope, and that `inputEscapeCondition` is not blank.

**`resolve(step, ctx)`** runs from `validatePipeline`, before execution. Push messages to `ctx.errors` for missing files, unknown variable references and so on; it may also rewrite fields in place (e.g. store a resolved absolute path). `ctx` has `helpers` (as above, plus `findPipelineFile(name, baseDir)`, `parsePipeline(content)` and `validatePipeline(pipeline, basePath)` for checking another pipeline), `basePath`, `allScopedPaths` (every valid `{scope:id}` path), `errors`, `loopId`, and `resolveChildren(children, loopId)`.

**`execute(step, ctx)`** returns a result object. `ctx`:
- `variables` — the shared variable map (read and resolve against it; the core stores the step's output)
- `basePath` — path of the pipeline file
- `debugCtx`, `isDebug`, `parentScope`, `breadcrumb`, `fullPath`
- `executeStep(step, basePath, variables, debugCtx, parentScope, breadcrumb)` — runs another step (used by containers)
- `helpers` — `resolveVariables(str)`, `resolveVariablesDetailed`, `extractVariables`, `assemblePrompt(step, basePath, variables, isDebug, { injectTools })`, `findPromptFile`, `injectToolsContext`, `runValidatorScript(script, input)` → `{ exitCode, stdout }`, `checkInputEscape(step, variables)` → a ready-made "skipped" result or `null`, `skillsPrompt(cwd)` → the skills section a prompt step's system prompt gets (names, descriptions, paths), `debugLog`, `debugLogSection`, `executePipeline(pipeline, userPrompt, pipelinePath, debugCtx)` → runs a parsed pipeline with its own variables, `withDebugLogFile(path, fn)` → writes every debug line inside `fn` to that file instead of the run's log, even without `--debug`
- `usage` — adds the step's model requests to the [token usage](#token-usage):
  - `usage.record({ session, model, input, cacheRead, cacheWrite5m, cacheWrite1h, output, longPrompt? })` — once per model request. `input` excludes cached tokens and cache writes; `longPrompt` is the prompt length limit the request exceeded, if the model costs more above it
  - `usage.incomplete(session, model, reason)` — marks the session's and the model's counts as incomplete

How the core treats a result:
- `stepType` is added to the result automatically
- `failed: true` **stops the pipeline immediately**; put the reason in `failReason`. Inside a loop, `failed` (or `modelFailed`) stops the loop with `child_step_failed`. (`modelFailed` and `validatorFailed` are the flags the built-in prompt step uses at top level)
- `escaped` set (any value other than `undefined`) marks the step as skipped: no output variable is set
- `noOutput: true` sets no output variable and, inside a loop, leaves the step out of the summary (the wait step returns it)
- otherwise `output` (a string) becomes `{step-id:output}`, and inside a loop `{loopId:step-id:output}`. Output escape conditions of loops are matched against it
- non-container steps also get their running steps line entry and `Running: ...` debug line from the core

**`report(result)`** returns the report lines for a step. Without it, the report shows `<type> Step: <id>`, a `FAILED`/`SKIPPED` marker, the timestamp and the output length.

### Summary hooks

An executor that implements `summarize` can run loop summaries: a loop selects it with `"summary": { "type": "<its type>", ... }`. The built-in `prompt` executor and the `claude` plugin both implement it; no executor is named in the core.

**`validateSummaryConfig(config, ctx)`** *(optional)* runs from `parsePipeline` for every loop whose `summary.type` is this executor. `config` is the whole `summary` object; the core has already checked `type`, `path`, `validator` and `wordLimit`, so check only your own fields (e.g. `model`, `effort`). Return an error message (by convention starting with `Loop step "<ctx.loopId>": summary.`) or `null`. `ctx`: `loopId`, `helpers` (the validation helpers above).

**`summarize(prompt, config, ctx)`** runs one summary call. `prompt` is the complete summary prompt (custom or built-in preamble, previous summary, this iteration's step outputs, instructions). `config` is the `summary` object with `path` and `validator` already resolved to absolute paths. `ctx`: `debugCtx`, `isDebug`, `loopId`, `iteration`, `helpers` (the execute helpers above, e.g. `debugLog`), `usage` (as for `execute`). Return a session:

```ts
interface SummarySession {
  output: string;                          // the model's answer to prompt
  reply(message: string): Promise<string>; // send a follow-up message in the same session, return the answer
  dispose(): void;                         // release the session
}
```

The core owns everything around the call: it retries a `summarize` that throws or returns an empty `output` (3 attempts), sends `summary.validator` feedback through `reply` (up to 10 attempts), always calls `dispose`, adds the summary header and stores `{loopId:output}`. Throw on failure instead of returning a failure object; the message is written to the debug log.

### Minimal plugin

`~/.pi/extensions/pipeliner-shout/index.ts`:

```ts
export const executor = {
  type: "shout",

  validate(step, ctx) {
    return typeof step.text === "string" ? null : `Shout step "${step.id}": text must be a string`;
  },

  resolve(step, ctx) {
    ctx.helpers.validateVariableRefs(step.text, step.id, ctx.errors, ctx.allScopedPaths);
  },

  async execute(step, ctx) {
    const skipped = ctx.helpers.checkInputEscape(step, ctx.variables);
    if (skipped) return skipped;
    const text = ctx.helpers.resolveVariables(step.text, ctx.variables).toUpperCase();
    return { stepId: step.id, output: text, timestamp: Date.now() };
  },
};

export default function () {}
```

```json
{ "id": "loud", "type": "shout", "text": "{planner:output}" }
```

## Claude Step (plugin)

The `claude` step type runs a prompt through the Claude Code CLI (`claude -p`) instead of a pi session. It is provided by the `pipeliner-claude` executor plugin at `~/.pi/extensions/pipeliner-claude/` (see its own `README.md`), not by the pipeliner core, so it needs that directory to exist. Requirements: the `claude` CLI on `PATH`, and a Node.js that provides `module.registerHooks` and runs `.ts` files natively (the tool bridge is a separate Node process; tested with Node 26.10 and Claude Code 2.1.300).

```json
{
    "id": "write_code",
    "type": "claude",
    "path": "my-prompt.md",
    "model": "sonnet",
    "effort": "high",
    "tools": ["read", "grep", "find", "ls", "search_docs", "run_tests"],
    "append": ["{user:prompt}", "{review_loop:reviewer:output}"],
    "validator": "validate-output.sh"
}
```

Fields — all behave like the same field of a [prompt step](#prompt-step) unless noted:
- `path` *(required)*, `append`, `prepend`, `input`, `inputEscapeCondition` — identical. The prompt is assembled the same way, except that no `tools:` line is injected into the prompt's frontmatter (the frontmatter is sent as written). The prompt file content, followed by the skills section a prompt step gets (when the step has `read` or `bash`), is passed with `--append-system-prompt` on every call, including validator `--resume` calls
- **`model`** *(optional, string)* — passed to `claude --model`: an alias (`opus`, `sonnet`, `haiku`) or a full model id. This is **not** the `provider/model-id` form of the prompt step. Absent: Claude's default model
- **`effort`** *(optional)* — passed to `claude --effort`; one of `low`, `medium`, `high`, `xhigh`, `max`. Rejected at parse time otherwise. Absent: Claude's default
- **`tools`** *(optional, array of strings)* — the same names as in a prompt step; see the mapping below. Empty array: no tools. Absent: the pi default set `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`
- **`retry`** *(optional, positive integer, default `3`)* — extra attempts when Claude produces no response (empty result, an error result, a crash or a timeout), 10 seconds apart, each in a fresh session
- **`validator`** *(optional)* — same script and search order as for a prompt step. On failure the script's output is sent to the **same Claude session** (`claude --resume`) and Claude answers again — up to 10 attempts, then the step fails
- **`timeout`** *(optional, positive integer, seconds, default `7200`)* — kills `claude` when exceeded; counts as a failed attempt

### Loop summaries with Claude

The plugin also implements the [summary hooks](#summary-hooks), so a loop can summarise through Claude:

```json
"summary": { "type": "claude", "model": "haiku", "effort": "low", "path": "my-summary-prompt.md", "validator": "validate-summary.sh" }
```

- **`model`** *(optional, string)* — passed to `claude --model`, as for a `claude` step. Absent: Claude's default model
- **`effort`** *(optional)* — passed to `claude --effort`; one of `low`, `medium`, `high`, `xhigh`, `max`. Rejected at parse time otherwise
- `path`, `validator`, `wordLimit` behave as for every [loop summary](#loop-step)
- Claude runs with no tools (`--tools ""`, no tool bridge, `--strict-mcp-config`) and a timeout of 7200 seconds. The prompt is sent as is. Validator feedback resumes the same Claude session (`--resume`)
- An empty answer, an error result, a crash or a timeout throws, so the core's summary retries apply (3 attempts)
- `--debug` log: `Claude summary for loop "<id>" iteration <n>: model=..., effort=...` plus the `[session] result:` line of each call

### Tool mapping

| Step `tools` entry | What Claude gets |
|--------------------|------------------|
| `read` / `write` / `edit` / `bash` | `Read` / `Write` / `Edit` / `Bash` |
| `grep` / `find` | `Grep` / `Glob` |
| `ls` | an `ls` tool provided by the bridge (Claude has no directory-listing tool) |
| any other name, e.g. `search_docs`, `run_tests` | the **pi tool of that name**, provided by the bridge as `mcp__pi__<name>` |

Claude is started with `--tools` set to exactly the mapped built-ins, `--strict-mcp-config` (so only the bridge's MCP server is available, none of the user's other MCP servers), `--disable-slash-commands`, and `--permission-mode dontAsk` with the mapped tools in `--allowedTools`. A tool that is not listed is therefore not available. Pipeline validation fails before anything runs when a `tools` entry is neither a Claude built-in name nor a tool registered by a pi extension.

### The pi tool bridge

Claude cannot use pi extension tools directly. For each `claude` step that lists pi tools, the plugin generates an MCP config that starts a small stdio MCP server (`bridge/server.ts`). The server:
1. discovers pi extensions in `~/.pi/extensions`, `~/.pi/agent/extensions` and `{project-root}/.pi/extensions` (later wins on equal tool names; `pipeliner` and `pipeliner-*` are skipped) — single `.ts/.js/.mjs` files and `*/index.ts|js|mjs`
2. calls each extension's default export with a shim `pi` object that records `registerTool(...)`
3. exposes only the tools the step asked for, with their original name, description and JSON schema, and `_meta["anthropic/maxResultSizeChars"] = 200000`, so Claude returns results up to 200,000 characters inline instead of saving them to a file (its default limit is 50,000)
4. runs a call through the tool's original `execute(id, params, signal, onUpdate, ctx)` with `ctx = { cwd }`, so scope blocking, locks, truncation and allow-lists implemented inside the tool apply unchanged

No tool is ported by hand: any pi tool that an extension registers works as soon as the extension exists. Limits:
- a tool that uses `ctx` beyond `cwd` (`ctx.sessionManager`, `ctx.model`, ...) fails when called, with an error naming the member (`ctx.hasUI` is `false`; `ctx.ui` calls are no-ops)
- other `pi.*` calls (`pi.on(...)`, `pi.registerCommand(...)`) are ignored with a warning on the bridge's stderr — so event hooks, such as one that blocks git commands, do **not** apply to Claude
- the pi SDK must be importable: it is resolved normally, else from the installation of the `pi` found on `PATH` (override with `PIPELINER_PI_SDK=<package dir>`)

### Result, logging and report

- The step's output is the `result` text of the Claude run, i.e. its final answer after the last tool call
- A step fails (`failed`, pipeline stops) when all attempts produce no response, or the validator is exhausted
- `--debug` log: the step config, the full prompt, every tool call and result (`[tool] → mcp__pi__run_tests({...})`, `[tool] ← ...`, truncated to 300 chars, `[error]` flag included), `[session] result:` with turns, input/output tokens and cost of that run, the complete validator loop, and the final output — the same layout as a prompt step
- Report: `Claude Step: <id>` with output preview, selected prompt, model and effort, token input/output and cost in USD; `Claude Step (FAILED)` / `(SKIPPED)` variants

Environment variables: `PIPELINER_CLAUDE_BIN` (path of the `claude` binary, default `claude`), `PIPELINER_CLAUDE_RETRY_WAIT_MS` (wait between attempts, default `10000`), `PIPELINER_PI_SDK` (see above).

## Pipeline Step (plugin)

The `pipeline` step type runs another pipeline file as one step. It is provided by the `pipeliner-pipeline` executor plugin at `~/.pi/extensions/pipeliner-pipeline/` (see its own `README.md`).

```json
{
    "id": "run_inner",
    "type": "pipeline",
    "name": "inner_pipeline",
    "prompt": "Process {first_step:output}",
    "input": "{first_step:output}",
    "inputEscapeCondition": "{{NOTHING TO DO}}"
}
```

Fields:
- **`name`** *(required, string)* — the pipeline to run, found with the same search order as `/pipe <name>`
- **`prompt`** *(required, string, may be empty)* — resolved against the variables, then passed to the inner pipeline as its `{user:prompt}`
- `input`, `inputEscapeCondition` — identical to a prompt step: the step is skipped when the resolved input contains the condition

Validation: the inner pipeline is found, parsed and validated together with the outer one; its errors are reported prefixed with `Pipeline step "<id>": pipeline "<name>":`. A pipeline that runs itself, directly or through another pipeline, is rejected.

Execution:
- The inner pipeline runs with its own variables (only `{user:prompt}`), so its step ids never clash with the outer pipeline's, and its prompts and scripts are found next to the inner pipeline file
- Its debug lines always go to their own `.pi/logs/pipeliner-debug-<timestamp>-<name>.log`, with or without `--debug`, and never to the outer run's log. The file starts with the `PIPELINE SETUP` lines `/pipe` writes (`Pipeline:`, `Full path:`, `Steps:`, `User prompt:`) and ends with the inner pipeline's [token usage](#token-usage) grand total, which the outer pipeline's grand total includes
- Output: `Log: .pi/logs/pipeliner-debug-<timestamp>-<name>.log`
- A failed inner pipeline fails the step (`failed`, pipeline stops) with `Pipeline "<name>": <inner reason>`
- Report: `Pipeline Step: <id>` (`— FAILED` / `— SKIPPED`), the pipeline name with its number of steps, the log file and the failure reason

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
| Loop running summary | `{<loopId>:output}` | Running merged summary when the loop has `summary` | Empty when `summary` is absent. For nested loops: `{outerLoop:innerLoop:output}`. |
| Project path | `{project:path}` | Absolute path of the project root | Resolves via `process.cwd()`. |
| AGENTS.md content | `{agents_md:prompt}` | Full text of `{project-root}/AGENTS.md` | Empty if file does not exist. Resolved in `append`/`prepend` fields (Prompt steps) and in `input` fields (all step types). |

### Where Variables Can Be Used

| Step Type | Field(s) | Notes |
|-----------|----------|-------|
| **Prompt** | `append`, `prepend`, `input` | `append`/`prepend`: string or array of strings, joined with `\n` before resolution. `input`: resolved and checked against `inputEscapeCondition` only. |
| **Python** | Every entry in `args`, `input` | `command` is NOT resolved — use a static executable path. `input`: resolved and checked against `inputEscapeCondition` only; not passed to the script. |
| **Bash** | Every entry in `args`, `input` | Resolved at execution time before the command runs. `input`: resolved and checked against `inputEscapeCondition` only; not passed to the shell. |
| **Claude** (plugin) | `append`, `prepend`, `input` | Same as a Prompt step. |
| **Other plugins** | Whatever the executor resolves | Plugins resolve variables through `ctx.helpers.resolveVariables` and declare them to the validator with `ctx.helpers.validateVariableRefs`. |

### Unresolved Variables

When a variable reference cannot be resolved, it is replaced with an **empty string** — no error or pipeline failure occurs.

- `{nonexistent-step:output}` → `""` (no step with that id)
- Step output referenced before the step has run → `""` (except a `persistOnFailure` output restored from a failed run, see [Persist On Failure](#persist-on-failure))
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
- Appends the file content to the system prompt and sends `prepend` then `append` text as the user message
- Sends the file content as the user message when neither `prepend` nor `append` is set
- Does NOT include any previous conversation history or session state (uses isolated in-memory sessions)
- AGENTS.md content is available via `{agents_md:prompt}` in `append`/`prepend` fields and in the `input` field of any step type

## Execution Rules

1. **Prompt type**: Resolve variables in `prepend`/`append`, append the content to the system prompt, send `[prepend + append]` as the user message (the content when both are empty).
   - **Skip behavior**: When `inputEscapeCondition` is set (requires `input`), the resolved `input` is checked before assembly; if it contains the escape substring, the step is skipped.
   - **Model failure**: If the model returns no text, the step first attempts in-session recovery before retrying:
     - `stopReason=length` (token limit reached mid-response): sends up to 10 continuations to the same session
     - `stopReason=stop` with non-zero output tokens (thinking-only output, e.g. Qwen3 generating `reasoning_content` but no text): sends one continuation to the same session
     If recovery fails or does not apply, or the session throws an error (logged as `model error: ...`), the step retries with a fresh isolated session (default 3 retries, 4 total attempts; see `retry`). If all attempts fail, the step is marked `FAILED` and the pipeline stops. Surfaced in the UI, final report, and debug log.
   - **Validator**: If `validator` is set, the script runs after each model response. On failure, the script's stdout is sent as a new user message in the same session. Up to 10 validator attempts total. If all fail, the step is marked `FAILED` and the pipeline stops.
2. **Loop type**: At the start of each iteration, resolve `input` and check `inputEscapeCondition`. If matched, the entire loop stops. Otherwise run all children in order (an `async` child runs in the background, see [Async Steps](#async-steps)). After all children complete, check if all `outputEscapeCondition` entries are satisfied simultaneously. If so, the loop exits. A `greedy` loop ends the iteration at the first escape child that misses and reorders the next one (see [Loop Step](#loop-step)). If `max` iterations complete without the condition being met, the pipeline fails.
3. **Python type**: Resolve `input`, check `inputEscapeCondition` (if set). Then execute script via spawn, capturing stdout and stderr.
4. **Bash type**: Resolve `input`, check `inputEscapeCondition` (if set). Then execute command via shell, capturing stdout and stderr.
5. **Plugin types** (e.g. `claude`): dispatched to the executor registered for the step's `type`. A result with `failed: true` stops the pipeline like a failed prompt step; otherwise its `output` becomes `{step-id:output}`. See [Executor Plugins](#executor-plugins) and [Claude Step](#claude-step-plugin).
6. Steps (and loop children, each iteration) start in declaration order; each waits for the one before it unless that one is `async`. A `wait` step waits for every running async step of its scope. See [Async Steps](#async-steps).
7. Variable resolution happens at execution time.

## Validation (BEFORE Execution)

When `/pipe` is invoked, the pipeline is validated:

1. JSON syntax is valid and parses correctly
2. Pipeline is a non-empty array of steps
3. Each step has a non-empty string `id` and a `type` that is registered (built-in or loaded plugin; otherwise `Invalid type in step "x": <type> (known types: ...)`). Beyond that, the step's structure is checked by its executor's `validate`:
   - **Prompt**: must have `id`, `type: "prompt"`, `path`
     - `append` and `prepend`: if present, must be a non-empty string or a non-empty array of non-empty strings
     - `tools`: if present, must be an array of strings (empty array is valid; each entry must be non-empty)
     - `append`, `prepend`, and `input` are validated for unknown variable references
     - `validator`: if present, must be a non-empty string resolving to an existing script file
   - **Loop**: must have `id`, `type: "loop"`, `max` (positive integer), `outputEscapeCondition` (non-empty object mapping child step IDs to non-empty substrings), `children` (non-empty array); optional `isolated` (boolean), `greedy` (boolean)
     - `children` may contain prompt, python, bash, wait, or nested loop steps — all validated recursively
     - All `append`/`prepend`/`input` fields on child prompt steps follow the same rules as top-level prompt steps
   - **Python**: must have `id`, `type: "python"`, `command`, `file`; optional `args`, `input`, `inputEscapeCondition`, `timeout`
     - `timeout` must be a positive integer
   - **Bash**: must have `id`, `type: "bash"`, `command`; optional `args`, `input`, `inputEscapeCondition`, `timeout`
     - `timeout` must be a positive integer
   - **Wait**: must have `id`, `type: "wait"` and nothing else
   - **Any step**: optional `async` (boolean), `persistOnFailure` (boolean)
   - **Claude** (plugin): must have `id`, `type: "claude"`, `path`; optional `append`, `prepend`, `input`, `inputEscapeCondition`, `tools`, `model`, `effort`, `retry`, `validator`, `timeout`
     - `effort` must be one of `low`, `medium`, `high`, `xhigh`, `max`; `model` a non-empty string; `retry` and `timeout` positive integers
   - **Other plugin types**: whatever the plugin's `validate` returns
4. All `id` values must be unique **within the same scope** (sibling steps only). Different scopes (top-level vs. loop children, or children of different loops) may reuse ids.
5. Prompt file paths must resolve to existing `.md` files (searched in: project prompts → home prompts → extension prompts)
6. Python `file` paths must resolve to existing scripts (searched in: project scripts → home scripts → extension scripts)
7. Bash `command`: if it looks like a script path, resolved using the same search order as Python
8. Plugin steps: the plugin's `resolve` runs (the `claude` step checks its prompt file, validator script, variable references and that every non-built-in entry of `tools` is a tool registered by a pi extension)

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
5. Variables referencing a step that hasn't run yet resolve to empty string; a reference to a running `async` step of the same scope waits for it (see [Async Steps](#async-steps))
6. Unknown step IDs **fail validation** before execution
7. Scoped references for nested steps use the full parent path: `{outerLoop:innerLoop:step:output}`

## Final Output

After successful validation and execution, a comprehensive structured report is produced containing:
- Pipeline file path and name used
- All prompt outputs with their IDs and prompts used (after variable resolution)
- All python/bash outputs (stdout/stderr combined) with script and args
- All claude-step outputs with model, effort, token usage and cost
- [Token usage](#token-usage) totals per model
- Loop iteration details (iteration count, why it stopped, running summary if the loop has `summary`)
- Variable resolution details for each prompt step
- Execution timestamps, total duration in hours, minutes and seconds (e.g. `33m 2s`; zero hours/minutes omitted) and token input/output stats for each prompt run
- Skipped steps: SKIPPED status, escaped flag, and matched condition text
- Loop iterations skipped by input escape condition: resolved input that triggered the skip
- **Failed pipeline**: `*** PIPELINE FAILED ***` banner, failed step labeled `Prompt Step (FAILED)`, `Status: FAILED — no response from model`

## Critical Rules

- Read pi SDK documentation for proper extension setup before implementing
- Follow existing patterns in other extensions if they exist
- An example pipeline JSON is already defined at `pipeliner/pipelines/simple_test.json`
- This is a dynamic extension that doesn't need to know the internal workings of steps — it parses the pipeline JSON and hands every step to the executor registered for its `type`. New step types are added as executor plugins, never by editing the core
