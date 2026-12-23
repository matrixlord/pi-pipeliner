import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export function enterProjectWithPrompt(name: string): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-project-"));
  fs.mkdirSync(path.join(dir, ".pi", "prompts"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".pi", "prompts", name), "Test prompt");
  const cwd = process.cwd();
  process.chdir(dir);
  process.on("exit", () => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
