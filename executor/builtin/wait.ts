import type { StepExecutor } from "../registry.js";

const label = (step: any, loopId?: string) =>
  loopId ? `Wait step "${step.id}" in loop "${loopId}"` : `Wait step "${step.id}"`;

const ALLOWED_FIELDS = new Set(["id", "type"]);

export const waitExecutor: StepExecutor = {
  type: "wait",
  waitsForAsync: true,

  validate(step, ctx) {
    const extra = Object.keys(step).filter(key => !ALLOWED_FIELDS.has(key));
    if (extra.length > 0) return `${label(step, ctx.loopId)}: only id and type are allowed, found ${extra.join(", ")}`;
    return null;
  },

  async execute(step) {
    return { stepId: step.id, noOutput: true, timestamp: Date.now() };
  },
};
