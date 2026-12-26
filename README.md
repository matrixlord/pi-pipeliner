# Pipeliner

An extension for the pi coding agent that runs multi-step LLM workflows. Write each step as a prompt file, list the steps in a JSON file, and run them all with `/pipe <name>`.

Built-in step types:
- [`prompt`](#prompt-step): runs a prompt file in a new pi session
- [`loop`](#loop-step): repeats steps until their outputs contain the text you ask for
- [`wait`](#wait-step): waits for the steps running in the background

Step types you can add with extensions:
- [`bash`](https://github.com/matrixlord/pi-pipeliner-bash): runs a shell command or script
- [`claude`](https://github.com/matrixlord/pi-pipeliner-claude): runs a prompt file through the Claude Code CLI
- [`pipeline`](https://github.com/matrixlord/pi-pipeliner-pipeline): runs another pipeline as one step
- [`python`](https://github.com/matrixlord/pi-pipeliner-python): runs a Python script

You can also [create your own](#create-an-extension).

## Install

Install [pi](https://pi.dev) first, then this extension:

```bash
pi install npm:pi-pipeliner
```

Or from GitHub:

```bash
git clone https://github.com/matrixlord/pi-pipeliner ~/.pi/agent/extensions/pipeliner
```

Use only one of the two ways: with both, `/pipe` stops working. Before you install from npm, delete `~/.pi/agent/extensions/pipeliner`.

## Quick start

This pipeline plans a change, then builds it. Create three files in your project:

`.pi/prompts/plan.md`
```markdown
Write a short implementation plan for the user's request. Do not change any files.
```

`.pi/prompts/build.md`
```markdown
Implement the plan you are given.
```

`.pi/pipelines/feature.json`
```json
[
    {
        "id": "plan",
        "type": "prompt",
        "path": "plan.md",
        "tools": ["read", "grep", "find", "ls"],
        "append": ["{user:prompt}"]
    },
    {
        "id": "build",
        "type": "prompt",
        "path": "build.md",
        "append": ["{user:prompt}", "{plan:output}"]
    }
]
```

Start pi in the project folder and run:

```
/pipe feature Add a dark mode switch to the settings page
```

`{user:prompt}` is the text after the pipeline name and `{plan:output}` is the answer of the `plan` step. See [Variables](#variables).

## Use it from Claude Code

With the [Claude Pi Pipeliner](https://github.com/matrixlord/claude-pi-pipeliner) plugin, you can run the same `/pipe` command in Claude Code. Your pipelines still run in pi.

## How to

### Repeat until a reviewer approves

A [loop](#loop-step) runs its children in order, again and again, until the named child outputs the text you choose:

```json
[
    {
        "id": "work",
        "type": "loop",
        "max": 5,
        "outputEscapeCondition": { "review": "APPROVED" },
        "children": [
            {
                "id": "develop",
                "type": "prompt",
                "path": "develop.md",
                "append": ["{user:prompt}", "{work:review:output}"]
            },
            {
                "id": "review",
                "type": "prompt",
                "path": "review.md",
                "append": ["{user:prompt}", "{work:develop:output}"]
            }
        ]
    }
]
```

In `review.md`, tell the model to answer `APPROVED` only when nothing is left to fix. From the second round on, `develop` gets the last review. Pick a text the reviewer does not write by accident: "not APPROVED" also contains `APPROVED`.

### Run steps at the same time

Add [`async`](#async-steps) to the steps that can run together. Here both reviews run at once, and `fix` waits for both because it uses their outputs:

```json
[
    { "id": "logic", "type": "prompt", "path": "logic.md", "async": true },
    { "id": "style", "type": "prompt", "path": "style.md", "async": true },
    {
        "id": "fix",
        "type": "prompt",
        "path": "fix.md",
        "append": ["{logic:output}", "{style:output}"]
    }
]
```

### Limit what a step can do

List the only tools it may use. This step can read files but not change them:

```json
{ "id": "review", "type": "prompt", "path": "review.md", "tools": ["read", "grep", "find", "ls"] }
```

### Choose a model for a step

```json
{ "id": "plan", "type": "prompt", "path": "plan.md", "model": "anthropic/claude-sonnet-5-6", "effort": "high" }
```

### Check an answer with a script

```json
{ "id": "data", "type": "prompt", "path": "data.md", "validator": "is-json.sh" }
```

`.pi/scripts/is-json.sh` is run with `bash` and gets the answer on stdin. Exit code `0` accepts it. With any other code, what the script prints is sent back to the model, which answers again. If it prints nothing, the model is only told that its answer was rejected:

```bash
python3 -m json.tool > /dev/null || { echo "Answer with valid JSON only."; exit 1; }
```

### Skip a step when there is nothing to do

`build` is skipped when the output of `plan` contains `NOTHING TO DO`:

```json
{
    "id": "build",
    "type": "prompt",
    "path": "build.md",
    "append": ["{plan:output}"],
    "input": "{plan:output}",
    "inputEscapeCondition": "NOTHING TO DO"
}
```

### See what happened

`/pipe --debug feature Add a dark mode switch` writes every prompt, answer and tool call to a [log file](#report-and-log).

## Reference

### Command

```
/pipe [--debug] <pipeline> [your text]
```

- `<pipeline>`: file name without `.json`
- `[your text]`: available to the steps as `{user:prompt}`. Line breaks and repeated spaces become one space
- `--debug`: writes a [log file](#report-and-log). It must come before the pipeline name

### Files

| Files | Project folder | Home folder |
|-------|----------------|-------------|
| Pipelines (`.json`) | `.pi/pipelines/` | `~/.pi/pipelines/` |
| Prompts (`.md`) | `.pi/prompts/` | `~/.pi/prompts/` |
| Scripts | `.pi/scripts/` | `~/.pi/scripts/` |

The project folder is the one you started pi in. When both folders have the file, the project's is used.

The `path` of a prompt can also be an absolute path, or a file in the folder of the pipeline file. That folder is searched last.

Pipelines run only in projects you trust, because a project's files can run code. If pi has not asked you yet, `/pipe` tells you to run `/trust` and restart pi. To trust the project for one run only, start pi with `--approve`.

A pipeline is a JSON array with at least one step. Before anything runs, the pipeline is checked: fields, prompt files, scripts and references to other steps. If something is wrong, you get the errors and no step runs.

### Fields for every step

| Field | Required | Description |
|-------|----------|-------------|
| `id` | yes | Name of the step, unique among the steps next to it |
| `type` | yes | Step type |
| `async` | no | `true` runs the step in the [background](#async-steps). Default `false` |
| `persistOnFailure` | no | `true` [keeps the output for the next run](#keep-outputs-after-a-failure) if this run fails. Default `false` |
| `input` | no | Text to check before the step runs. It is not sent to the model |
| `inputEscapeCondition` | no | The step is skipped when `input` contains this exact text |

A `wait` step accepts only `id` and `type`.

### Prompt step

Each prompt step runs in a new session. It does not see your chat or the other steps, only its prompt file, its variables and what pi gives every session: your `AGENTS.md` or `CLAUDE.md` files and, if the step has `read` or `bash`, your skills or those that `skills` matches.

| Field | Required | Description |
|-------|----------|-------------|
| `path` | yes | Prompt file, for example `"review.md"` |
| `append` | no | Text added after the prompt file. A string, or an array of strings joined with line breaks |
| `prepend` | no | Text added before the prompt file. Same format as `append` |
| `tools` | no | The only tools the model may use: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` or tools of your pi extensions. Empty list: no tools. Default: pi's default tools (`read`, `write`, `edit`, `bash`, unless you changed `defaultTools` in pi's settings) and all tools of your pi extensions |
| `skills` | no | The only skills the model is told about: regular expressions for their names, for example `["^frontend-", "^docs$"]`. Empty list: no skills. Default: all your pi skills |
| `model` | no | `"provider/model-id"`. Default: the model selected in pi |
| `effort` | no | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Default: pi's default thinking level |
| `retry` | no | Extra attempts when the model fails or gives no answer. At least `1`, default `3`. The first retry waits 10 seconds, each further one twice as long |
| `validator` | no | Bash script that checks the answer, up to 10 times. To use another language, call it from the bash script |

- With `append` or `prepend`, the prompt file goes into the system prompt and the added text is the user message. Without them, the prompt file is the user message
- Unknown names in `tools` are ignored
- `skills` needs `read` or `bash`: without them the model gets no list of skills. A skill is listed when at least one expression matches a part of its name, upper and lower case count. Skills with `disable-model-invocation: true` are never listed. `skills` only changes the list: it does not affect `/skill:<name>`, and with `read` or `bash` the model can still open the file of any skill
- The step's output is the model's text after its last tool call
- An attempt that makes the same tool call 10 times in a row is stopped and counts as failed
- When pi compacts the context before the model has answered, the prompt is sent again, up to 10 times in a row. After that the attempt counts as failed
- When the model's output limit cuts an answer off, the text is used and the [report](#report-and-log) shows a warning
- When a model error cuts an answer off, its text is not used and the attempt counts as failed, also when it answers the validator
- When a command or another part of a pi extension handles the prompt, for example because it starts with `/deploy`, and the model does not start within 10 seconds, the step fails without a retry. What a validator prints never runs a command
- When the validator rejects 10 answers, the pipeline stops, also inside a loop. An empty answer counts as rejected without running the script, and the last rejection is sent again
- A validator that prints more than 50 million characters is stopped and the answer is rejected. The model is only told that the script printed too much text
- When you quit pi, a running validator is stopped. Programs that it started can keep running

### Loop step

| Field | Required | Description |
|-------|----------|-------------|
| `max` | yes | Most rounds to run, a whole number of at least `1`. If the loop has not ended by then, the pipeline stops as failed |
| `children` | yes | Steps to run each round. Any type, loops included |
| `outputEscapeCondition` | yes | `{ "<child id>": "<text>" }`. The loop ends after a round in which every named child's output contains its text. A `wait` step or a loop without `summary` has no output: name one only if the loop can end through `input` and `inputEscapeCondition` |
| `input`, `inputEscapeCondition` | no | Checked before every round. On a match the loop ends and the pipeline continues with the next step |
| `greedy` | no | `true` ends a round as soon as a named child misses its text. Default `false` |
| `isolated` | no | `true` clears the outputs and summary of the loop each time it starts. Use it for a loop inside another loop. Default `false` |
| `summary` | no | Keeps a [summary](#loop-summary) of all rounds |

**Outputs.** Use `{loopId:childId:output}`, inside the loop and after it. A child reads the outputs of the children that already ran this round, and those of the previous round for the others.

**Nested loops.** Write the full path: `{outer:inner:childId:output}`.

**Greedy loops.** Use `greedy` to avoid paying for all reviewers when one already found a problem:
- After a miss, no further child starts. Children already running finish, then the next round starts
- In the next round, the children that missed run first among the named ones. The other named children run only if none of them misses again
- Children not named in `outputEscapeCondition` keep their place
- The output of a named child that did not run in a round is cleared
- The loop ends only after a round in which every named child ran and matched

#### Loop summary

After each round, a model merges the outputs of the children into one running summary, available as `{loopId:output}`. Children read the summary of the previous rounds. Steps after the loop read the final one.

```json
"summary": { "model": "anthropic/claude-haiku-5-5", "wordLimit": 200 }
```

`{}` uses all defaults.

| Field | Description |
|-------|-------------|
| `type` | Step type that writes the summary. Default `prompt` |
| `path` | Prompt file that starts the request to the model. The outputs and the format rules are added after it. Default: a built-in text |
| `validator` | Script that checks the summary, as in a prompt step |
| `wordLimit` | Most words per child. Default `300` |
| `model`, `effort` | As in a prompt step |

The summary starts with a line that says which rounds it covers. The model that writes it has no tools. If a summary fails 3 times, the loop continues with the previous one.

### Wait step

```json
{ "id": "all_reviews", "type": "wait" }
```

The next step starts only after every `async` step before it has finished. In a loop, it waits for the `async` children of that loop. It has no output.

### Async steps

- A step with `"async": true` runs in the background and the next step starts at once
- A step that uses the output of a running `async` step waits for it
- All `async` steps finish before the pipeline ends. In a loop, they finish before the round ends
- When a step fails, no new step starts and the running ones finish

### Variables

| Variable | Value |
|----------|-------|
| `{user:prompt}` | The text after the pipeline name, under the line `# Original user prompt`. In the `input` of a loop, only the text |
| `{stepId:output}` | Output of a step |
| `{loopId:childId:output}` | Output of a step in a loop |
| `{loopId:output}` | [Summary](#loop-summary) of a loop |
| `{project:path}` | Path of the project folder |
| `{agents_md:prompt}` | Text of the project's `AGENTS.md`. Only in `append`, `prepend` and `input`. Prompt steps already get this file from pi |
| `{new:line}` | A line break |

- Use them in `append`, `prepend` and `input`. They are not filled in inside prompt files. Step types added by extensions list their own fields
- Values are inserted as written. Text in a value that looks like a variable, such as `{plan:output}`, is not filled in
- A step that has not run yet or was skipped gives an empty text, unless an output [kept from a failed run](#keep-outputs-after-a-failure) exists. A skipped step in a loop always gives an empty text
- Any `{...}` with a `:` inside is read as a variable, also JSON such as `{"a": "b"}`. Put such text in the prompt file
- A misspelled variable or a reference to a step that does not exist is an error before the run. In the `input` of a nested loop it gives an empty text
- In `append` and `prepend`, each value is put between `<input source="...">` and `</input>`, so the model sees where it comes from

### When a pipeline stops

A pipeline stops as failed when:
- a prompt step gets no answer after all its attempts, or its model is unknown or has no credentials
- the validator of a prompt step rejects 10 answers
- a loop reaches `max`
- a step type added by an extension reports a failure

### Keep outputs after a failure

With `"persistOnFailure": true`, the output of a step is saved in `.pi/state/<pipeline>.json` in the project folder when the run fails. The next run of the same pipeline with the same text starts from the first step again, but every step can already read the saved output. For example, the developer starts with the last review. A successful run deletes what was saved. So does a failed run with the same text when all outputs to keep are empty. If the file cannot be written or deleted, you get a warning. An `isolated` loop clears its saved outputs when it starts.

### Stop a pipeline

Press Esc in the prompt box of pi while a pipeline runs, and choose `Stop`. pi stays open.

- Esc first does what it always does in pi: it closes menus, and cancels an answer of pi or a `!` command
- Running steps end and no new step starts. The report says that you stopped the pipeline
- Programs that a step started get 5 seconds to end, then they are killed. Commands of pi's `bash` tool are killed at once
- A program that keeps running after the one that started it ended is not stopped, unless it still prints to the step
- A tool of a pi extension that does not support stopping finishes first
- Outputs are kept as [after a failure](#keep-outputs-after-a-failure)
- With several pipelines, `Keep running` asks about the next one

### Report and log

While a pipeline runs, pi shows the running steps and their time. At the end you get a report: the result of each step, why the pipeline failed, the duration and the tokens used per model. It starts with a warning for each answer of a `prompt` step, and each loop summary of the type `prompt`, that the model's output limit cut off. Steps inside a loop are listed with a short status, such as `success` or `failed`, not always all of them, but always the failed ones. For a loop with `input`, the report also shows the start of the input of each round.

With `pi -p` and `--mode json` there is no interface: messages and the report go to stderr, without the running steps. The exit code is `1` when a pipeline fails or cannot start.

Starting, switching or reloading a session (`/new`, `/resume`, `/fork`, `/reload`) does not stop the pipeline. The report appears in the session you are in when it ends.

`--debug` also writes `.pi/logs/pipeliner-debug-<time>-<pipeline>.log` with every prompt, answer, tool call, variable and loop round, and every model error of a prompt step or loop summary. The folder is in the root of the git repository that contains the pipeline file, or in the project folder when there is none. Every run has its own file, also when several run at the same time. Arguments and results of tool calls are cut to 300 characters. The report ends with the path. When the folder cannot be written, the log is added to `pipeliner-debug.log` in pi's agent folder, normally `~/.pi/agent`, instead. The lines of an `async` step are written together when it finishes.

Next to it, with the same name, a `.jsonl` file is written for log software such as Kibana, or an agent that follows the run. Every line is one JSON object, written at once, also in `async` steps:

```json
{"@timestamp":"2026-12-25T16:40:12.345Z","log.level":"info","message":"[tool] ← bash …","event.action":"tool.end","event.outcome":"success","event.duration":41000000,"trace.id":"…","span.id":"…","pipeliner":{"pipeline":"feature","step":"review","step_type":"prompt","step_path":"dev:review","async":false,"iteration":2,"tool":"bash","tool_call_id":"…","tool_output":"…","parent_span":"…","seq":57}}
```

- The names outside `pipeliner` are from the Elastic Common Schema. `event.duration` is in nanoseconds. When a step or pipeline fails or crashes, `error.message` of its `step.end` or `pipeline.end` has the reason. A failed tool call has the `event.outcome` `failure` and its error in `tool_output`
- `trace.id` is the same in the whole run, `span.id` in one run of a step (a step in a loop gets a new one each round), and `pipeliner.parent_span` is the span around it. A pipeline inside another one writes to the same file. Without `--debug`, a pipeline started by a [`pipeline` step](https://github.com/matrixlord/pi-pipeliner-pipeline) gets a file next to its own log, and pipelines inside it write to that file
- `event.action` is one of:

| Action | Fields in `pipeliner` |
|--------|-----------------------|
| `pipeline.start`, `pipeline.end` | `file`, `input`, `steps`; `status` |
| `step.start`, `step.end` | `status` (`succeeded`, `failed`, `skipped`, `stopped` or `crashed`) and `output` at the end |
| `loop.iteration` | `iteration`, `max` |
| `tool.start`, `tool.end` | `tool`, `tool_call_id`, `tool_input`, `tool_output`, not cut |
| `model.thinking`, `model.message` | The text is in `message`. Some providers give only a summary of the thinking, or none |
| `model.usage` | `model`, `session`, `tokens`, `cost_usd` |
| `validator.end` | `exit_code` |
| `log` | Every other line of the log |

- Step types from extensions can add their own actions with [`logEvent`](#context)
- The file can be many times larger than the log, because `tool_input`, `tool_output` and `output` are not cut

Logs and [saved outputs](#keep-outputs-after-a-failure) can contain your prompts, the models' answers and file contents. To keep them out of git, add these lines to the `.gitignore` in the root of the repository:

```
**/.pi/logs/
**/.pi/state/
```

Token usage looks like this:

```
Token usage per model:
  anthropic/claude-sonnet-5-6: uncached input=412, cached input=1830211, cache write 5m=0, cache write 1h=96120, output=20455
```

- The five counts do not overlap. Multiply each by its price and add them up
- Retries, validator rounds and summaries are included
- `[prompts over N tokens]` marks requests above the length from which the model costs more
- `(incomplete: <reason>)` means that some requests ended without final counts, or that their prompt length is unknown
- Tokens and cost also count in pi's footer and `/session` (pi 1.8.0 or newer), except after you start, switch or reload a session while the pipeline runs

## Create an extension

An extension adds one step type. This one adds `shout`, which outputs its text in capitals.

`~/.pi/agent/extensions/pipeliner-shout/index.ts`
```ts
export const executor = {
  type: "shout",

  validate(step, ctx) {
    return typeof step.text === "string" ? null : `Shout step "${step.id}": text must be a string`;
  },

  resolve(step, ctx) {
    ctx.helpers.validateVariableRefs([step.text, step.input ?? ""], step.id, ctx.errors, ctx.allScopedPaths);
  },

  async execute(step, ctx) {
    const skipped = ctx.helpers.checkInputEscape(step, ctx.variables);
    if (skipped) return skipped;
    const text = ctx.helpers.resolveVariables(step.text, ctx.variables);
    return { stepId: step.id, output: text.toUpperCase(), timestamp: Date.now() };
  },
};

export default function () {}
```

Use it in a pipeline:

```json
{ "id": "loud", "type": "shout", "text": "{plan:output}" }
```

Keep the empty default export: pi also loads this file as an extension, and reports an error without it.

If a step starts a process, stop it in a `process.on("exit", ...)` handler at the top level of your file, not in pi's `session_shutdown` event:
- pi also sends `session_shutdown` on `/new`, `/resume`, `/fork` and `/reload`, and a pipeline keeps running then
- Pipeliner loads your file itself and never calls the default export, so a handler registered there usually does not know the processes of your steps

### Where to put it

| Location | Available in |
|----------|--------------|
| `~/.pi/agent/extensions/pipeliner-<name>/` | all projects |
| `<project>/.pi/extensions/pipeliner-<name>/` | that project |
| Package `pi-pipeliner-<name>` from npm, git or a local folder, installed with `pi install` | all projects, or one with `pi install -l` |

- The folder or package needs an `index.ts`, `index.js` or `index.mjs` that exports `executor`. Without one, the files listed under `pi.extensions` in its `package.json` are used
- A package from git must also list its index file under `pi.extensions` in its `package.json`. Otherwise it is not found
- `~/.pi/extensions/pipeliner-<name>/` also works, but only with an index file. pi itself does not load extensions from there
- Extensions that are disabled in pi's settings are left out. An npm package, or a folder with an `index.mjs`, cannot be disabled without `pi.extensions` in its `package.json`: remove it instead
- Extensions given with `pi -e` are not found. To test one, put it in the project's `.pi/extensions/` or run `pi install ./<folder>`
- New folders are found on the next `/pipe`. After you edit a `.ts` file, run `/reload`. After you edit a `.js` or `.mjs` file, restart pi
- When two extensions add the same type, the project's wins over the global one, a folder over a package, and `~/.pi/extensions/` over `~/.pi/agent/extensions/`. All win over a built-in type
- An extension that cannot be loaded is skipped with a warning
- Import your own files with their real extension: `./run.ts`

### Executor

| Member | Required | Description |
|--------|----------|-------------|
| `type` | yes | Value of `type` in the pipeline |
| `execute(step, ctx)` | yes | Runs the step and returns a [result](#result) |
| `validate(step, ctx)` | no | Checks the fields. Returns an error message or `null` |
| `resolve(step, ctx)` | no | Checks files and variables before the run. Add messages to `ctx.errors`. It can change the step, for example `step.script = ctx.helpers.resolveScriptPath(step.script, ctx.basePath)`, so that `execute` gets the full path |
| `report(result)` | no | Returns the lines of the final report. Not used for a step inside a loop. Default: type, id, status and output length |
| `container` | no | `true` when the step has `children` |
| `waitsForAsync` | no | `true` when the step waits for all running `async` steps |
| `summarize`, `validateSummaryConfig` | no | Let loops use the type for [summaries](#write-loop-summaries) |

The fields `id`, `type`, `async`, `persistOnFailure`, `input` and `inputEscapeCondition` are checked for you. `persistOnFailure` and `async` have no effect on the `children` of your own step type. To support `input` and `inputEscapeCondition`, call `validateVariableRefs` and `checkInputEscape` as in the example.

### Context

`validate` gets:
- `loopId`: id of the loop around the step, if any
- `validateChildren(children, loopId)`: for steps with `children`. Checks them and returns an error message or `null`: return it from your `validate`. `loopId` is the id of your own step
- `helpers`:

| Helper | Description |
|--------|-------------|
| `validateVariableRefs(text, stepId, errors, allScopedPaths)` | Adds an error for each unknown variable. Use it in `resolve` |
| `validateAppendOrPrepend(value, stepId, field, loopId?, stepLabel?)` | Error message or `null` |
| `validateSkills(value, stepId, loopId?, stepLabel?)` | Error message or `null`. Expects an array of regular expressions |
| `validateModelField(value, stepId, loopId?)` | Error message or `null`. Expects `provider/model-id` |
| `resolvePromptPath(path, basePath)`, `resolveScriptPath(path, basePath)` | Full path of the file. Check that it exists |
| `extractVariables(text)` | The variables in a text, as `{ id, type }` |

`resolve` gets:
- `errors`: add your messages here
- `basePath`: path of the pipeline file
- `allScopedPaths`: all step paths that variables can refer to
- `loopId`: id of the loop around the step, if any
- `resolveChildren(children, loopId)`: for steps with `children`. Adds their errors to `errors`. `loopId` is the id of your own step
- `helpers`: the ones of `validate`, and:

| Helper | Description |
|--------|-------------|
| `findPipelineFile(name, projectFolder)` | `{ path, fullPath, searchLocations }`. Throws when not found |
| `parsePipeline(json)` | `{ success, pipeline, error }` |
| `validatePipeline(pipeline, pipelinePath)` | `{ success, errors }` |

`execute` gets:
- `variables`: current values, for the helpers
- `basePath`, `isDebug`, `debugCtx`
- `parentScope`: path of the steps around this one, for example `outer:inner`. Empty at the top level
- `breadcrumb`, `fullPath`: the same path as shown while the pipeline runs, without and with this step
- `executeStep(child, basePath, variables, debugCtx, scope, fullPath)`: runs a child step and returns its result
  - `scope` is the path of your own step: `` ctx.parentScope ? `${ctx.parentScope}:${step.id}` : step.id ``
  - The output is not stored. When `result.output` is not `undefined` and `noOutput` is not set, set `` ctx.variables[`${scope}:${child.id}:output`] `` yourself. Loops have no `output` and store their summary themselves
  - A failed child has `failed`, `modelFailed` or `validatorFailed` set to `true`. `modelError` says why the model failed, if known
- `usage`: adds your [token counts](#count-tokens) to the report
- `signal`: an `AbortSignal` that aborts when the user stops the pipeline. End your work then: the pipeline waits for your step. What you return or throw after that counts as stopped. Needs Pipeliner 0.1.5 or later
- `helpers`:

| Helper | Description |
|--------|-------------|
| `checkInputEscape(step, variables)` | Result to return when the step must be skipped, else `null` |
| `resolveVariables(text, variables)` | Text with the variables filled in |
| `resolveVariablesDetailed(text, variables)` | `{ text, varDetails }`, with each value between `<input>` tags |
| `resolveInput(input, variables)` | The `input` text as `checkInputEscape` sees it |
| `extractVariables(text)` | The variables in a text, as `{ id, type }` |
| `assemblePrompt(step, basePath, variables, isDebug, { injectTools })` | `{ promptUsed, systemPrompt, userPrompt, resolvedPath }` built from `path`, `append` and `prepend`. `promptUsed` is the complete text. When the step must be skipped, the object has `escaped: true` instead: add `stepId` and return it |
| `findPromptFile(name, basePath)` | Path of a prompt file |
| `injectToolsContext(text, tools)` | Prompt text with a `tools:` line in its frontmatter |
| `killOnStop(process, signal, finishes?)` | Ends a child process and the programs it started when `signal` aborts, after 5 seconds with `SIGKILL`. A program whose command contains the text `finishes` ends on its own. Needs Pipeliner 0.1.5 or later |
| `pause(ms, signal)` | Waits, but not longer than until `signal` aborts. Needs Pipeliner 0.1.5 or later |
| `runValidatorScript(script, answer, signal?)` | `{ exitCode, stdout }`. `script` must be the full path of a bash script. `exitCode` is `1` when a signal ends the script, for example a crash, or when the script is stopped because it printed more than 50 million characters. When a rejecting script prints nothing, `stdout` is a standard message for the model |
| `skillsPrompt(cwd, patterns?)` | Text that lists the available pi skills. `patterns`: only the skills whose name matches one of these regular expressions |
| `executePipeline(pipeline, userPrompt, pipelinePath, debugCtx)` | Runs a parsed and validated pipeline. Returns `{ steps, failed, failReason }` |
| `debugLog(line, details?)`, `debugLogSection(title)` | Write to the `--debug` log and its [`.jsonl` file](#report-and-log), with the source filled in. `details` go only to the `.jsonl`: `action`, `level` (`debug`, `info`, `warn`, `error`), `outcome` (`success`, `failure`, `unknown`), `durationMs`, `error` (a text or an `Error`), and any field of your own, except the names of the source: `pipeline`, `step`, `step_type`, `step_path`, `async`, `iteration`, `summary`, `parent_span`, `seq` |
| `logEvent(message, details?)` | Writes only to the `.jsonl` file. Needs Pipeliner 0.1.4 or later |
| `withDebugLogFile(path, fn)` | Sends the log lines of `fn` to another file. When a `.jsonl` file is already being written, by a run with `--debug` or an outer `withDebugLogFile`, the lines stay in it. Otherwise they go to a `.jsonl` file next to `path` |

`executeStep`, `runValidatorScript`, `skillsPrompt`, `executePipeline` and `withDebugLogFile` return promises: use `await`.

### Result

| Field | Description |
|-------|-------------|
| `stepId`, `timestamp` | Id of the step and `Date.now()` |
| `output` | Text for `{stepId:output}` |
| `failed`, `failReason` | `failed: true` stops the pipeline and shows the reason. Use it instead of throwing: after a thrown error there is no report |
| `escaped` | Set it to `true` to mark the step as skipped. Leave it out otherwise |
| `noOutput` | `true` when the step has no output |

You can add more fields for your `report`.

### Count tokens

- `usage.record({ session, model, input, cacheRead, cacheWrite5m, cacheWrite1h, output, longPrompt, cost })`: call it once per model request. `input` excludes cached tokens and cache writes. `longPrompt` is optional: the prompt length above which the model costs more, if the request passed it. `cost` is optional: `{ total }` in dollars, for pi's own totals. Left out, it counts as `0`
- `usage.incomplete(session, model, reason)`: marks the counts as incomplete

### Write loop summaries

With `summarize`, a loop can use your type: `"summary": { "type": "shout" }`.

- `summarize(prompt, config, ctx)` sends `prompt` to your model and returns:

  ```ts
  {
    output: string;                          // the summary
    reply(message: string): Promise<string>; // continues the same session, used for validator feedback
    dispose(): void;                         // closes the session
  }
  ```

  Throw an error when it fails. It is tried 3 times. `config` is the `summary` object. `ctx` has `loopId`, `iteration`, `isDebug`, `debugCtx`, `helpers` and `usage`
- `validateSummaryConfig(config, ctx)` checks your own `summary` fields. Returns an error message or `null`. `ctx` has `loopId` and `helpers`. `type`, `path`, `validator` and `wordLimit` are checked for you

## Run the tests

The tests run in a git clone, not from the npm install. In the folder of the clone:

```bash
bash run-tests.sh
```

Add tests as `tests/<name>.test.ts`. The total counts only the lines that start with `Results: `, such as `Results: 3 passed, 0 failed`.
