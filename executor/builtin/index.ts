import { registerExecutor } from "../registry.js";
import { promptExecutor } from "./prompt.js";
import { loopExecutor } from "./loop.js";
import { waitExecutor } from "./wait.js";

export const builtinExecutors = [promptExecutor, loopExecutor, waitExecutor];

export function registerBuiltinExecutors(): void {
  for (const executor of builtinExecutors) {
    registerExecutor(executor, "builtin");
  }
}
