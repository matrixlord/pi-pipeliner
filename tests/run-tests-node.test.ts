import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) { console.log(`  PASS: ${message}`); passed++; }
  else { console.error(`  FAIL: ${message}`); failed++; }
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function run(tests: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "pipeliner-run-tests-"));
  try {
    const bin = join(dir, "bin");
    const project = join(dir, "project");
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), "#!/bin/bash\necho npx was called\nexit 1\n", { mode: 0o755 });
    cpSync(join(root, "tests", "mocks"), join(project, "tests", "mocks"), { recursive: true });
    cpSync(join(root, "run-tests.sh"), join(project, "run-tests.sh"));
    writeFileSync(join(project, "source.ts"), "export const value: number = 1;\n");
    for (const [name, code] of Object.entries(tests)) writeFileSync(join(project, "tests", `${name}.test.ts`), code);
    const path = [bin, dirname(process.execPath), process.env.PATH].join(delimiter);
    const result = spawnSync("bash", [join(project, "run-tests.sh")], { encoding: "utf8", env: { ...process.env, PATH: path } });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("\nrun-tests.sh needs only node");
{
  const result = run({
    local: 'import { value } from "../source.js";\nconsole.log(`local ${value}`);\n',
    sdk: 'import * as sdk from "@earendil-works/pi-coding-agent";\nawait Promise.resolve();\nconsole.log(`sdk ${typeof sdk}`);\n',
  });
  assert(!result.stdout.includes("npx was called"), "npx is not called");
  assert(result.stdout.includes("local 1"), "a test that imports a local file runs");
  assert(result.stdout.includes("sdk object"), "a test that uses the pi SDK and top-level await runs");
  assert(result.status === 0 && !result.stdout.includes("Failed files:"), "the run succeeds");
  assert(result.stderr === "", "node prints no warnings");
}

console.log("\nrun-tests.sh reports broken tests");
{
  const result = run({
    exits: "process.exit(1);\n",
    imports: 'import "../missing.js";\n',
    works: 'console.log("works");\n',
  });
  assert(result.status === 1, "the run fails");
  assert(result.stdout.includes("Failed files: exits.test.ts imports.test.ts\n"), "only the broken files are listed");
  assert(result.stderr.includes("ERR_MODULE_NOT_FOUND"), "the import error is visible");
}

console.log("\nrun-tests.sh counts only the results of the tests");
{
  const logs = 'console.log("attempt 1/3 failed");\nconsole.log("7 passed");\nconsole.log("Old Results: 4 passed, 5 failed");\n';
  const results = (passed: number, failed: number) => `console.log("\\nResults: ${passed} passed, ${failed} failed");\n`;
  const good = run({ logs: logs + results(3, 0), works: results(2, 0) });
  assert(good.stdout.includes("Total: 5 passed, 0 failed\n"), "log text is not counted");
  assert(good.status === 0, "log text does not fail the run");
  const bad = run({ exits: `${logs}${results(1, 2)}process.exit(1);\n`, works: results(2, 0) });
  assert(bad.stdout.includes("Total: 3 passed, 2 failed\n"), "failed tests are counted");
  assert(bad.status === 1 && bad.stdout.includes("Failed files: exits.test.ts\n"), "failed tests fail the run");
  const exitsZero = run({ silent: results(1, 2) });
  assert(exitsZero.status === 1 && exitsZero.stdout.includes("Total: 1 passed, 2 failed\n"), "failed tests fail the run even when the file exits with 0");
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
