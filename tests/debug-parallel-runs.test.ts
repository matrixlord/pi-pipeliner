// Tests that /pipe --debug runs at the same time write complete, separate logs.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import extension from "../index.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-parallel-runs-")));
const pipelines = path.join(dir, ".pi", "pipelines");
const plugin = path.join(dir, ".pi", "extensions", "pipeliner-pause");
fs.mkdirSync(path.join(dir, ".git"));
fs.mkdirSync(pipelines, { recursive: true });
fs.mkdirSync(plugin, { recursive: true });
fs.writeFileSync(path.join(plugin, "index.mjs"), `export const executor = {
  type: "pause",
  async execute(step, ctx) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (ctx.isDebug) ctx.helpers.debugLog("line of " + step.id + " for " + ctx.variables["user:prompt"]);
    return { stepId: step.id, output: "done", timestamp: Date.now() };
  },
};
`);
for (const name of ["one", "two"]) {
  fs.writeFileSync(path.join(pipelines, `${name}.json`), JSON.stringify([
    { id: `${name}_a`, type: "pause" },
    { id: `${name}_async`, type: "pause", async: true },
    { id: `${name}_loop`, type: "loop", max: 1, outputEscapeCondition: { [`${name}_child`]: "done" }, children: [{ id: `${name}_child`, type: "pause" }] },
  ]));
}

let handler: any;
extension({ on() {}, registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; } } as any);
const cwd = process.cwd();
process.chdir(dir);

const ui = { notify() {}, setWorkingMessage() {}, setWidget() {} };
const run = (args: string) => handler(args, { ui, cwd: dir, isIdle: () => true, isProjectTrusted: () => true });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const logOf = (result: any): string => /Full debug log: (.+)$/.exec(result.report)?.[1] ?? "";
const count = (text: string, part: string) => text.split(part).length - 1;

function assertOwnLog(result: any, name: string, prompt: string): void {
  const text = fs.readFileSync(logOf(result), "utf8");
  const ids = ["a", "async", "child"].map(id => `${name}_${id}`);
  assert(["PIPELINE SETUP", "PIPELINE EXECUTION START", "PIPELINE EXECUTION END"].every(title => count(text, `>> ${title}`) === 1), `${name} ${prompt}: one setup, start and end`);
  assert(ids.every(id => count(text, `line of ${id} for ${prompt}\n`) === 1) && count(text, "line of ") === ids.length, `${name} ${prompt}: only its own lines, all of them`);
}

try {
  console.log("Two pipelines");
  {
    const first = run("--debug one p1");
    await pause(100);
    const results = await Promise.all([first, run("--debug two p2")]);
    assertOwnLog(results[0], "one", "p1");
    assertOwnLog(results[1], "two", "p2");
  }

  console.log("\nThe same pipeline, started together");
  {
    const prompts = Array.from({ length: 30 }, (_, i) => `p${i + 1}`);
    const results = await Promise.all(prompts.map(prompt => run(`--debug one ${prompt}`)));
    assert(new Set(results.map(logOf)).size === prompts.length, "one log file per run");
    results.forEach((result, i) => assertOwnLog(result, "one", prompts[i]));
  }

  console.log("\nA run without --debug");
  {
    const first = run("--debug one p1");
    await pause(100);
    const results = await Promise.all([first, run("two p2")]);
    assertOwnLog(results[0], "one", "p1");
    assert(results[1].success === true && logOf(results[1]) === "", "succeeds without a log");
  }

  console.log("\nLog folder not usable");
  {
    const logs = path.join(dir, ".pi", "logs");
    fs.rmSync(logs, { recursive: true, force: true });
    fs.writeFileSync(logs, "");
    const home = process.env.HOME;
    process.env.HOME = path.join(dir, "home");
    try {
      const result = await run("--debug one p1");
      assert(result.success === true, "the pipeline still runs");
      assertOwnLog(result, "one", "p1");
    } finally {
      if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    }
  }
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
