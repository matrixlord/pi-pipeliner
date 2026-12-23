import * as fs from "fs";
import { initDebugLogger, resetDebugLogger, getLogPath, debugLog, debugLogSection } from "../debug-logger.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

console.log("debug-logger tests");

const tmpRoot = fs.mkdtempSync(`${process.env.TEMP || "/tmp"}/pipeliner-debug-test-`);

try {
  // Create a fake project structure with its own .git marker so findProjectRoot stops here
  const simulatedGitRoot = `${tmpRoot}/simulated-project`;
  fs.mkdirSync(simulatedGitRoot, { recursive: true });
  fs.writeFileSync(`${simulatedGitRoot}/.git`, "");

  const fakePipelinePath = `${simulatedGitRoot}/pipelines/test.json`;
  
  assert(getLogPath() === null, "getLogPath returns null before init");

  initDebugLogger(fakePipelinePath);

  const logPath = getLogPath();
  assert(logPath !== null && typeof logPath === "string", "initDebugLogger sets a non-null log path (simulated git root)");
  assert(/\/pipeliner-debug-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-test\.log$/.test(logPath ?? ""), "log file name is the prefix, the timestamp, then the pipeline name");

  if (logPath) {
    debugLog("test message one");
    
    // Verify logs dir is under the simulated project's .pi/logs, not some ancestor
    assert(logPath.includes(".pi"), "logs written to a directory containing .pi");
    const expectedLogsDir = `${simulatedGitRoot}/.pi/logs`;
    assert(logPath.startsWith(expectedLogsDir), `log path ${logPath} starts with expected dir ${expectedLogsDir}`);

    // Second init should not change the log path (singleton behavior)
    const secondFakePath = `${simulatedGitRoot}/pipelines/second.json`;
    initDebugLogger(secondFakePath);
    assert(getLogPath() === logPath, "second initDebugLogger call does not change existing log path");

    // Write more content and verify it appends (not replaces)
    debugLogSection("TEST SECTION START");
    debugLog("PIPELINE SETUP section message");
    debugLog("PIPELINE EXECUTION START section message");

    const content = fs.readFileSync(logPath, "utf8");
    assert(content.includes("[") && content.includes("]"), "debug log contains timestamp brackets in simulated test");
    assert(content.includes("test message one"), "first test message written to file (simulated)");
    assert(content.includes("TEST SECTION START"), "debugLogSection writes section name to log file");
    assert(content.includes("PIPELINE SETUP section message"), "PIPELINE SETUP log message written");
    assert(content.includes("PIPELINE EXECUTION START section message"), "PIPELINE EXECUTION START log message written");
    // Verify section header format uses >> separator (no duplicate START/END sections in log)
    const sectionHeaders = content.split("\n").filter(l => l.includes(">>"));
    assert(sectionHeaders.length === 1, "only one section header written (no duplicates)");

    // Multi-line messages should be stamped once, not once per line
    debugLog("first line\nsecond line\nthird line");
    const multiLineContent = fs.readFileSync(logPath, "utf8");
    const stampedLines = multiLineContent.split("\n").filter(l => l.startsWith("[") && l.includes("] "));
    const multiLineStamps = stampedLines.filter(l => l.includes("first line") || l.includes("second line") || l.includes("third line"));
    assert(multiLineStamps.length === 1, "multi-line message produces only one timestamped line");
    assert(multiLineContent.includes("first line\nsecond line\nthird line"), "multi-line message content preserved in full");

    // resetDebugLogger clears the path so the next init creates a new file
    resetDebugLogger();
    assert(getLogPath() === null, "resetDebugLogger clears the log path");

    const thirdFakePath = `${simulatedGitRoot}/pipelines/third.json`;
    initDebugLogger(thirdFakePath);
    const newLogPath = getLogPath();
    assert(newLogPath !== null, "initDebugLogger after reset creates a new log path");
    assert(newLogPath !== logPath, "new log path is different from the previous run's path");

    debugLog("second run message");
    const newContent = fs.readFileSync(newLogPath!, "utf8");
    assert(newContent.includes("second run message"), "second run writes to the new log file");
    assert(!newContent.includes("test message one"), "second run log does not contain first run's messages");

  } else {
    console.error(`  FAIL: getLogPath was null after init`); failed++;
  }

} finally {
  try { 
    const remaining = `${tmpRoot}`;
    if (fs.existsSync(remaining)) fs.rmSync(tmpRoot, { recursive: true }); 
  } catch (e) {}
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
