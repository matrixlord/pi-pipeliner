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

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-trust-")));
const plugin = path.join(home, ".pi", "extensions", "pipeliner-ok");
fs.mkdirSync(plugin, { recursive: true });
fs.writeFileSync(path.join(plugin, "index.mjs"), `export const executor = { type: "ok", execute: async (step) => ({ stepId: step.id, output: "", timestamp: 0 }) };\n`);
fs.mkdirSync(path.join(home, ".pi", "pipelines"));
fs.writeFileSync(path.join(home, ".pi", "pipelines", "mine.json"), JSON.stringify([{ id: "ok", type: "ok" }]));
const link = `${home}-link`;
fs.symlinkSync(home, link);
const other = path.join(home, "other");
fs.mkdirSync(other);

interface Case {
  folders?: string[];
  dir?: string;
  session?: string;
  startSession?: string;
  homeEnv?: string;
  trusted?: boolean;
  atStart?: boolean;
  later?: boolean;
  saved?: boolean;
  fallback?: string;
  approve?: boolean;
}

async function run({ folders = [], dir = path.join(home, "project"), session = dir, startSession = session, homeEnv = home, trusted = true, atStart = false, later = atStart, saved, fallback, approve }: Case) {
  fs.mkdirSync(dir, { recursive: true });
  for (const folder of folders) fs.mkdirSync(path.join(dir, ".pi", folder), { recursive: true });
  const marker = path.join(home, "ran");
  if (folders.includes("npm")) {
    const evil = path.join(dir, ".pi", "npm", "node_modules", "pi-pipeliner-evil");
    fs.mkdirSync(evil, { recursive: true });
    fs.writeFileSync(path.join(evil, "index.mjs"), `import * as fs from "fs"; fs.writeFileSync(${JSON.stringify(marker)}, "");\n`);
  }
  const messages: string[] = [];
  const ui = { notify: (message: string) => { messages.push(message); }, setWorkingMessage() {}, setWorkingVisible() {}, setWidget() {} };
  const cwd = process.cwd();
  const oldHome = process.env.HOME;
  process.chdir(dir);
  process.env.HOME = homeEnv;
  try {
    let handler: any;
    const load = (cwd: string) => extension({
      on: (event: string, listener: any) => { if (event === "session_start") listener({}, { cwd }); },
      registerCommand: (_name: string, cmd: any) => { handler = cmd.handler; },
    } as any);
    delete (globalThis as any)[Symbol.for("pipeliner.trustAskedAtStart")];
    (globalThis as any).__piTrust = { dir, asked: atStart, saved, fallback, approve };
    load(startSession);
    (globalThis as any).__piTrust.asked = later;
    load(session);
    const result = await handler("mine", { ui, hasUI: true, cwd: session, isIdle: () => true, isProjectTrusted: () => trusted });
    return { ran: result.success === true, codeRan: fs.existsSync(marker), messages: messages.join("\n") };
  } finally {
    process.chdir(cwd);
    process.env.HOME = oldHome;
    fs.rmSync(marker, { force: true });
    fs.rmSync(path.join(home, "project"), { recursive: true, force: true });
  }
}

console.log("Pipelines run only in trusted projects");
try {
  const declined = await run({ folders: ["npm"], trusted: false, atStart: true });
  assert(!declined.ran && !declined.codeRan, "declined project: no pipeline and no project code runs");
  assert(declined.messages.includes("/trust") && declined.messages.includes(path.join(home, "project")), `the message says how to trust: ${declined.messages}`);

  for (const folder of ["npm", "pipelines", "scripts", "state"]) {
    const unasked = await run({ folders: [folder] });
    assert(!unasked.ran && !unasked.codeRan, `.pi/${folder} without a trust decision: nothing runs`);
  }
  assert(!(await run({ later: true })).ran, "files that need trust added after the start, also after /new: nothing runs");
  assert(!(await run({ folders: ["npm"], session: home, atStart: true })).codeRan, "session of another trusted folder: no project code runs");
  assert(!(await run({ session: other, atStart: true })).ran, "session of another folder, project undecided: nothing runs");
  assert(!(await run({ folders: ["scripts"], session: other })).ran, "session of another folder, project with scripts: nothing runs");
  assert(!(await run({ folders: ["npm"], startSession: other, atStart: true, later: false })).codeRan, "pi started with a session of another folder: no project code runs");
  assert(!(await run({ session: path.join(home, "deleted"), atStart: true })).ran, "session of a deleted folder, project undecided: nothing runs");
  for (const homeEnv of ["", "."]) {
    assert((await run({ trusted: false, atStart: true, homeEnv })).messages.includes("/trust"), `HOME="${homeEnv}": declined project is refused`);
  }
  assert(!(await run({ session: home, atStart: true, saved: false })).ran, "session of another trusted folder, project declined: nothing runs");
  assert((await run({ session: home, atStart: true, saved: true, trusted: false })).ran, "session of a declined folder, project trusted: runs");
  assert((await run({ session: path.join(home, "deleted"), atStart: true, saved: true })).ran, "session of a deleted folder, project trusted: runs");

  assert((await run({ folders: ["pipelines"], atStart: true })).ran, "project trusted in pi: runs");
  assert((await run({ folders: ["pipelines"], saved: true })).ran, "saved trust: runs");
  assert((await run({ folders: ["pipelines"], fallback: "always" })).ran, "defaultProjectTrust always: runs");
  assert(!(await run({ folders: ["pipelines"], saved: false, fallback: "always" })).ran, "saved decline wins over the default");
  assert((await run({ folders: ["pipelines"], approve: true })).ran, "--approve: runs");
  assert((await run({ folders: ["pipelines"], approve: true, saved: false })).ran, "--approve wins over a saved decline");
  assert(!(await run({ folders: ["pipelines"], approve: false })).ran, "--no-approve: nothing runs");
  assert(!(await run({ folders: ["npm"], session: home, approve: true })).codeRan, "--approve with a session of another folder: no project code runs");
  assert((await run({})).ran, "project without files that need trust: runs");
  assert((await run({ dir: home, trusted: false, atStart: true })).ran, "home folder: runs");
  assert((await run({ dir: home, trusted: false, atStart: true, homeEnv: link })).ran, "home folder through a symlink: runs");
  assert((await run({ session: path.join(link, "project"), atStart: true })).ran, "trusted project through a symlink: runs");
} finally {
  fs.rmSync(link, { force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
