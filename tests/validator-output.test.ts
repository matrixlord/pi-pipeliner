// Verifies that the text a validator script prints is returned undamaged:
// imports the real prompt.ts with the mocked SDK.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validator-output-"));

async function outputOf(script: string): Promise<string> {
  const file = path.join(dir, "check.sh");
  fs.writeFileSync(file, script);
  return (await runValidatorScript(file, "answer")).stdout;
}

const split = (fd: number) => `printf '\\342\\202' >&${fd}; sleep 0.2; printf '\\254' >&${fd}\n`;

console.log("Validator output: character split between two chunks");

assert(await outputOf(split(1)) === "€", "kept whole in stdout");
assert(await outputOf(split(2)) === "€", "kept whole in stderr");

fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
