import { registerExecutor } from "../registry.js";
import { promptExecutor } from "./prompt.js";
import { pythonExecutor } from "./python.js";
import { bashExecutor } from "./bash.js";
import { loopExecutor } from "./loop.js";
import { waitExecutor } from "./wait.js";

export const builtinExecutors = [promptExecutor, pythonExecutor, bashExecutor, loopExecutor, waitExecutor];

export function registerBuiltinExecutors(): void {
  for (const executor of builtinExecutors) {
    registerExecutor(executor, "builtin");
  }
}
