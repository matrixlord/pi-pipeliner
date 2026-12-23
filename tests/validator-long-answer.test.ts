// Verifies that a validator script decides by its exit code and text, also
// when it does not read a long answer: imports the real prompt.ts with the
// mocked SDK.
//
// Run via run-tests.sh (requires the .loader marker for the mock hooks).

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runValidatorScript } from "../executor/prompt.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) { console.log(`  PASS: ${message}`); passed++;
  } else { console.error(`  FAIL: ${message}`); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validator-long-answer-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

const LONG = 1_000_000;

async function check(script: string, length: number, exitCode: number, stdout: string, message: string): Promise<void> {
  const file = path.join(dir, "check.sh");
  fs.writeFileSync(file, script);
  const result = await runValidatorScript(file, "x".repeat(length));
  assert(result.exitCode === exitCode && result.stdout === stdout, message);
}

console.log("Validator with a long answer");

await check("exit 0", LONG, 0, "", "accepts without reading");
await check("echo bad; exit 1", LONG, 1, "bad", "rejects without reading, text kept");
await check("head -c 5; exit 1", LONG, 1, "xxxxx", "rejects after reading the start");
await check("wc -c | tr -d ' '; exit 3", LONG, 3, String(LONG), "gets the whole answer when it reads it");

console.log("Validator with a short answer");

await check("exit 0", 10, 0, "", "accepts without reading");
await check("cat; exit 1", 10, 1, "xxxxxxxxxx", "rejects after reading");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
