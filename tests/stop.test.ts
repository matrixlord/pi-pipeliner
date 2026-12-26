// Tests for Esc during a pipeline: the question, and what a stop does to the running and the next steps.

import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import extension from "../index.js";
import { pipelineRuns } from "../executor/pipeline-runs.js";
import { executePrompt } from "../executor/prompt.js";
import { killOnStop, stoppedProcessesEnded } from "../executor/stop.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean): Promise<boolean> {
  for (let i = 0; i < 200 && !condition(); i++) await wait(20);
  return condition();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-stop-"));
for (const folder of ["pipelines", "prompts", "extensions/pipeliner-hang"]) fs.mkdirSync(path.join(dir, ".pi", folder), { recursive: true });
fs.writeFileSync(path.join(dir, ".pi", "prompts", "hello.md"), "Hello");
fs.writeFileSync(path.join(dir, ".pi", "extensions", "pipeliner-hang", "index.mjs"), `import { spawn } from "node:child_process";
export const executor = {
  type: "hang",
  async execute(step, ctx) {
    globalThis.__ran.push(step.id);
    const result = { stepId: step.id, output: step.id, timestamp: Date.now() };
    if (step.quick) return result;
    const proc = step.stubborn ? spawn("bash", ["-c", "trap '' TERM; while true; do sleep 0.2; done"]) : undefined;
    if (proc) { ctx.helpers.killOnStop(proc, ctx.signal); globalThis.__stubborn = proc.pid; }
    await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve));
    if (step.throws) throw new Error("interrupted");
    return result;
  },
};
`);
const ran: string[] = ((globalThis as any).__ran = []);
const cwd = process.cwd();
process.chdir(dir);

const handlers: Record<string, any> = {};
let command: any;
extension({ on(name: string, handler: any) { (handlers[name] ??= []).push(handler); }, registerCommand(_name: string, cmd: any) { command = cmd.handler; } } as any);
const emit = (name: string, event: any, ctx?: any) => { for (const handler of handlers[name] ?? []) handler(event, ctx); };

const ESC = "\x1b";
const editor = { keybindings: { matches: (data: string, action: string) => action === "app.interrupt" && data.startsWith(ESC) }, isShowingAutocomplete: () => pi.suggestions };
const pi = { focused: editor as any, suggestions: false, idle: true, text: "", screen: [] as any[], questions: [] as any[], notes: [] as any[], press: (_data: string): any => undefined };
const ui = {
  notify(text: string, type?: string) { pi.notes.push({ text, type }); },
  setWorkingMessage() {},
  setWorkingVisible() {},
  setWidget(_key: string, content: any) { if (typeof content === "function") content({ getFocusedComponent: () => pi.focused, get children() { return [{ children: pi.screen }]; } }); },
  getEditorText: () => pi.text,
  onTerminalInput(handler: any) { pi.press = handler; },
  select(title: string, options: string[], { signal }: any) {
    return new Promise((resolve) => {
      const question = { title, options, closed: false, answer: resolve };
      signal.addEventListener("abort", () => { question.closed = true; resolve(undefined); });
      pi.questions.push(question);
    });
  },
};
const ctx: any = { ui, mode: "tui", hasUI: true, cwd: dir, isIdle: () => pi.idle, isProjectTrusted: () => true};
emit("session_start", { reason: "startup" }, ctx);

const asks = () => {
  const before = pi.questions.length;
  const consumed = pi.press(ESC)?.consume === true;
  return consumed && pi.questions.length === before + 1;
};
const answer = async (text: string | undefined) => { pi.questions.at(-1).answer(text); await wait(0); };

function start(name: string, steps: any[]) {
  fs.writeFileSync(path.join(dir, ".pi", "pipelines", `${name}.json`), JSON.stringify(steps));
  ran.length = 0;
  pi.notes = [];
  return command(name, ctx);
}

try {
  console.log("The question");
  {
    assert(!asks(), "no pipeline: Esc stays with pi");
    const early = { status: "running", setComplete() {} };
    pi.screen = [early];
    pi.press("x");
    pi.screen = [];
    const run = start("one", [{ id: "a", type: "hang" }, { id: "b", type: "hang" }]);
    await until(() => ran.length === 1);

    assert(!asks(), "a ! command that ran before the pipeline keeps its Esc");
    early.status = "complete";

    pi.focused = {};
    assert(!asks(), "a dialog keeps its Esc");
    pi.focused = editor;
    pi.suggestions = true;
    assert(!asks(), "suggestions keep their Esc");
    pi.suggestions = false;
    pi.idle = false;
    assert(!asks(), "an answer of pi keeps its Esc");
    pi.idle = true;
    pi.text = "!ls";
    assert(!asks(), "a ! command in the prompt box keeps its Esc");
    pi.text = "";
    const bash = { status: "running", setComplete() {} };
    pi.screen = [{ children: [] }, bash];
    assert(!asks(), "a running ! command keeps its Esc");
    pi.screen = [];
    emit("session_start", { reason: "reload" }, ctx);
    assert(!asks(), "also after /reload, which takes it off the screen");
    bash.status = "complete";
    pi.text = " !ls";
    assert(!asks(), "a space before ! changes nothing");
    pi.text = "";
    assert(pi.press("\x1b[27;1:3u") === undefined, "releasing Esc does not ask");

    assert(asks(), "Esc asks after the ! commands ended");
    const question = pi.questions.at(-1);
    assert(question.title === 'Stop pipeline "one"?' && question.options.join() === "Stop,Keep running", "title and answers");
    assert(!asks(), "no second question while one is open");
    await answer("Keep running");
    assert(ran.join() === "a" && pipelineRuns.size === 1, "Keep running changes nothing");

    pi.screen = [{ status: "running", setComplete() {} }];
    pi.press("x");
    pi.screen = [];
    emit("session_start", { reason: "new" }, ctx);
    assert(asks(), "Esc asks in the next session");
    await answer("Stop");
    const { success, report } = await run;
    assert(ran.join() === "a", "no next step starts");
    assert(success === false && report.includes("STOPPED BY THE USER") && !report.includes("FAILED"), "the report says stopped");
    assert(pi.notes.at(-1).type === "info", "the report is no error");
    assert(!asks(), "Esc is pi's again");
  }

  console.log("The question closes with the pipeline");
  {
    const run = start("short", [{ id: "p", type: "prompt", path: "hello.md" }]);
    let finish: any;
    (globalThis as any).__piMock = { replies: ["done"], beforeSettle: () => new Promise((resolve) => { finish = resolve; }) };
    await until(() => finish !== undefined);
    assert(asks(), "asks");
    finish();
    assert((await run).success === true && pi.questions.at(-1).closed, "closed, the pipeline succeeded");
    delete (globalThis as any).__piMock;
  }

  console.log("Two pipelines");
  {
    const first = start("first", [{ id: "a", type: "hang" }]);
    const second = start("second", [{ id: "b", type: "hang" }]);
    await until(() => ran.length === 2);
    asks();
    await answer("Keep running");
    assert(pi.questions.at(-1).title === 'Stop pipeline "second"?', "Keep running asks about the next one");
    await answer("Stop");
    assert((await second).success === false && pipelineRuns.size === 1, "only the second one stopped");
    asks();
    await answer("Stop");
    await first;
    assert(pipelineRuns.size === 0, "the first one stopped");
    const reloaded = await import(new URL("../executor/pipeline-runs.ts?reloaded", import.meta.url).href);
    assert(reloaded.pipelineRuns === pipelineRuns, "a new instance of the extension sees the same runs");
  }

  console.log("Three pipelines");
  {
    const one = start("p1", [{ id: "a", type: "hang" }]);
    const two = start("p2", [{ id: "b", type: "hang" }]);
    const three = start("p3", [{ id: "c", type: "hang" }]);
    await until(() => ran.length === 3);
    asks();
    [...pipelineRuns][1].stop.abort();
    await two;
    await answer("Keep running");
    assert(pi.questions.at(-1).title === 'Stop pipeline "p3"?', "one that ended meanwhile is skipped");
    await answer("Stop");
    asks();
    await answer("Stop");
    await Promise.all([one, three]);
  }

  console.log("Loops, async steps, thrown errors and saved outputs");
  {
    const loop = { id: "l", type: "loop", max: 3, outputEscapeCondition: { c: "NEVER" }, children: [
      { id: "a", type: "hang", quick: true, persistOnFailure: true },
      { id: "b", type: "hang", async: true, throws: true },
      { id: "c", type: "hang" },
    ] };
    const run = start("loop", [loop, { id: "next", type: "hang" }]);
    await until(() => ran.length === 3);
    asks();
    await answer("Stop");
    const { report } = await run;
    assert(ran.join() === "a,b,c", "no next round and no next step");
    assert(report.includes("STOPPED BY THE USER") && !report.includes("interrupted"), "an error during the stop is not a failure");
    const saved = JSON.parse(fs.readFileSync(path.join(dir, ".pi", "state", "loop.json"), "utf8"));
    assert(saved.variables["l:a:output"] === "a", "persistOnFailure keeps the output");
  }

  console.log("Validators, summaries and processes that ignore SIGTERM");
  {
    const slow = path.join(dir, "slow.sh");
    const pidFile = path.join(dir, "validator.pid");
    fs.writeFileSync(slow, `echo $$ > ${pidFile}; sleep 20`);
    const child = { id: "a", type: "hang", quick: true };
    const loop = (summary: any) => ({ id: "l", type: "loop", max: 1, summary, outputEscapeCondition: { a: "NEVER" }, children: [child] });
    const stopped = async (name: string, step: any, isRunning: () => boolean) => {
      fs.rmSync(pidFile, { force: true });
      const run = start(name, [step]);
      await until(isRunning);
      const from = Date.now();
      asks();
      await answer("Stop");
      const { report } = await run;
      return report.includes("STOPPED BY THE USER") && !pi.notes.some((note) => note.type === "error") && Date.now() - from < 4000;
    };
    const mock = (): any => ((globalThis as any).__piMock = { replies: ["one", "two"] });

    mock();
    assert(await stopped("validator", { id: "p", type: "prompt", path: "hello.md", validator: slow }, () => fs.existsSync(pidFile)), "a validator of a prompt step ends");
    mock();
    assert(await stopped("summary-validator", loop({ validator: slow }), () => fs.existsSync(pidFile)), "a validator of a summary ends");

    const summary = mock();
    let settle: any;
    summary.beforeSettle = () => new Promise((resolve) => { settle = resolve; });
    const finishOnAbort = setInterval(() => { if (summary.aborted) settle?.(); }, 20);
    assert(await stopped("summary", loop({}), () => settle !== undefined) && summary.aborted === 1, "a summary is aborted, and the loop did not fail");
    clearInterval(finishOnAbort);
    delete (globalThis as any).__piMock;

    const run = start("stubborn", [{ id: "s", type: "hang", stubborn: true }]);
    await until(() => (globalThis as any).__stubborn !== undefined);
    await wait(200);
    asks();
    await answer("Stop");
    await run;
    let alive = true;
    try { process.kill((globalThis as any).__stubborn, 0); } catch { alive = false; }
    assert(!alive, "the pipeline ends after the processes of its steps");
  }

  console.log("Prompt step");
  {
    const mock: any = ((globalThis as any).__piMock = { replies: ["x"] });
    const stop = new AbortController();
    mock.beforeSettle = async () => { stop.abort(); };
    const usage: any = { record() {}, incomplete() {} };
    const step: any = { id: "p", type: "prompt", path: "hello.md" };
    const base = path.join(dir, ".pi", "pipelines", "p.json");
    const error = await executePrompt(step, base, {}, { signal: stop.signal } as any, usage).then(() => "", (err: any) => err.name);
    assert(error === "AbortError" && mock.aborted === 1, "the running answer is aborted");

    const early = new AbortController();
    (globalThis as any).__piMock = { replies: ["x"], handled: (_message: any, _options: any, run: any) => { early.abort(); void run(); return true; } };
    await executePrompt(step, base, {}, { signal: early.signal } as any, usage).catch(() => {});
    assert((globalThis as any).__piMock.aborted === 2, "a run that starts after the stop is aborted too");

    const waiting = new AbortController();
    (globalThis as any).__piMock = { replies: [new Error("down"), "late"] };
    const start = Date.now();
    setTimeout(() => waiting.abort(), 200);
    await executePrompt(step, base, {}, { signal: waiting.signal } as any, usage).catch(() => {});
    assert(Date.now() - start < 5000, "the wait before a retry ends at once");
    delete (globalThis as any).__piMock;
  }

  console.log("Processes");
  {
    const stop = new AbortController();
    const done = path.join(dir, "done.txt");
    const finishing = path.join(dir, "finishing.sh");
    fs.writeFileSync(finishing, `sleep 1; echo done > ${done}`);
    const proc = spawn("bash", ["-c", `sleep 7396 & echo $!; bash ${finishing} & wait`]);
    let child = "";
    proc.stdout.on("data", (chunk) => { child += chunk; });
    await until(() => child !== "");
    await wait(200);
    killOnStop(proc, stop.signal, finishing);
    stop.abort();
    await stoppedProcessesEnded(stop.signal);
    let alive = true;
    try { process.kill(Number(child), 0); } catch { alive = false; }
    assert(!alive, "processes started by the process end too");
    assert(fs.existsSync(done), "a process that must finish does, before the step ends");

    const left = spawn("bash", ["-c", "sleep 8 & echo done"]);
    const closed = new Promise((resolve) => left.on("close", resolve));
    const late = new AbortController();
    killOnStop(left, late.signal);
    await new Promise((resolve) => left.on("exit", resolve));
    const leftAt = Date.now();
    late.abort();
    await closed;
    assert(Date.now() - leftAt < 2000, "a program left running does not hold up the stop");

    const daemon = path.join(dir, "daemon.sh");
    fs.writeFileSync(daemon, "sleep 8 > /dev/null 2>&1 & sleep 1");
    const starter = spawn("bash", ["-c", `bash ${daemon}; true`]);
    await wait(400);
    const server = new AbortController();
    killOnStop(starter, server.signal, daemon);
    const serverAt = Date.now();
    server.abort();
    await stoppedProcessesEnded(server.signal);
    assert(Date.now() - serverAt < 4000, "a program that a finishing process leaves running does not either");

    const stubborn = spawn("bash", ["-c", "trap '' TERM; echo up; while true; do sleep 0.2; done"]);
    await new Promise((resolve) => stubborn.stdout.once("data", resolve));
    const hard = new AbortController();
    killOnStop(stubborn, hard.signal);
    hard.abort();
    await stoppedProcessesEnded(hard.signal);
    assert(stubborn.signalCode === "SIGKILL", "a process that ignores SIGTERM is killed");
  }
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
