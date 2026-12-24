import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { initDebugLogger, resetDebugLogger, getLogPath, debugLog, withDebugLogFile, withBufferedDebugLog } from "../debug-logger.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-log-file-"));
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

console.log("withDebugLogFile writes to its own file without a main log");
{
  resetDebugLogger();
  const file = path.join(root, "logs", "a.log");
  const value = await withDebugLogFile(file, async () => {
    debugLog("inside a");
    return 42;
  });
  debugLog("outside a");
  assert(value === 42, "returns the callback's value");
  assert(read(file).includes("inside a"), "creates the directory and writes lines inside the callback");
  assert(!read(file).includes("outside a"), "lines after the callback are not written to it");
  assert(getLogPath() === null, "does not set the main log path");
}

console.log("\nwithDebugLogFile keeps the main log separate");
{
  resetDebugLogger();
  fs.writeFileSync(path.join(root, ".git"), "");
  initDebugLogger(path.join(root, "pipelines", "main.json"));
  const main = getLogPath()!;
  const file = path.join(root, "logs", "b.log");
  debugLog("main before");
  await withDebugLogFile(file, async () => {
    debugLog("inside b");
    await new Promise((r) => setTimeout(r, 5));
    debugLog("inside b after await");
  });
  debugLog("main after");
  assert(read(main).includes("main before") && read(main).includes("main after"), "main log keeps its lines");
  assert(!read(main).includes("inside b"), "main log gets none of the callback's lines");
  assert(read(file).includes("inside b") && read(file).includes("inside b after await"), "callback lines go to its file across awaits");
}

console.log("\nconcurrent callbacks and buffered sections write to their own files");
{
  const c = path.join(root, "logs", "c.log");
  const d = path.join(root, "logs", "d.log");
  await Promise.all([
    withDebugLogFile(c, async () => { await new Promise((r) => setTimeout(r, 5)); debugLog("line c"); }),
    withDebugLogFile(d, async () => { await withBufferedDebugLog(async () => { debugLog("buffered d"); await new Promise((r) => setTimeout(r, 1)); }); }),
  ]);
  assert(read(c).includes("line c") && !read(c).includes("buffered d"), "first callback file has only its line");
  assert(read(d).includes("buffered d") && !read(d).includes("line c"), "buffered section flushes into its callback's file");
  resetDebugLogger();
}

console.log("\nwithDebugLogFile inside a buffered section writes to its own file");
{
  resetDebugLogger();
  const e = path.join(root, "logs", "e.log");
  await withBufferedDebugLog(async () => {
    await withDebugLogFile(e, async () => {
      debugLog("inside e");
      await withBufferedDebugLog(async () => { debugLog("nested buffer e"); });
    });
  });
  assert(read(e).includes("inside e") && read(e).includes("nested buffer e"), "file gets every line without a main log");

  initDebugLogger(path.join(root, "pipelines", "main2.json"));
  const main = getLogPath()!;
  const f = path.join(root, "logs", "f.log");
  await withBufferedDebugLog(async () => {
    debugLog("buffered before f");
    await withDebugLogFile(f, async () => { debugLog("inside f"); });
    debugLog("buffered after f");
    assert(!read(main).includes("buffered before f"), "lines around the callback stay buffered");
  });
  assert(read(f).includes("inside f") && !read(f).includes("buffered"), "file gets only the callback's lines");
  assert(read(main).includes("buffered before f") && read(main).includes("buffered after f") && !read(main).includes("inside f"), "main log gets only the lines around the callback");
  resetDebugLogger();
}

console.log("\nunusable log folder: the log goes to the home folder");
{
  const home = process.env.HOME;
  const homeLog = path.join(root, "home", ".pi", "agent", "pipeliner-debug.log");
  const logs = path.join(root, ".pi", "logs");
  const start = (name: string) => {
    resetDebugLogger();
    initDebugLogger(path.join(root, "pipelines", "main.json"));
    debugLog(name);
    return getLogPath();
  };
  process.env.HOME = path.join(root, "home");
  try {
    fs.chmodSync(logs, 0o555);
    assert(start("read-only folder") === homeLog && read(homeLog).includes("read-only folder"), "folder is not writable");
    fs.chmodSync(logs, 0o755);
    assert(path.dirname(start("writable folder")!) === logs && !read(homeLog).includes("writable folder\n"), "folder is writable again");

    fs.rmSync(logs, { recursive: true });
    fs.writeFileSync(logs, "");
    assert(start("plain file") === homeLog && read(homeLog).includes("plain file"), "folder is a file");
    const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(root, "agent2");
    try {
      assert(start("moved agent folder") === path.join(agentDir, "pipeliner-debug.log") && !read(homeLog).includes("moved agent folder"), "agent folder was moved with PI_CODING_AGENT_DIR");
    } finally {
      delete process.env.PI_CODING_AGENT_DIR;
    }
    fs.rmSync(logs);

    fs.chmodSync(path.dirname(logs), 0o555);
    assert(start("no folder") === homeLog && read(homeLog).includes("no folder"), "folder cannot be created");

    fs.chmodSync(homeLog, 0o444);
    assert(start("nowhere") === null, "no log path when the home folder is not usable either");
  } finally {
    fs.chmodSync(path.dirname(logs), 0o755);
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    resetDebugLogger();
  }
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
