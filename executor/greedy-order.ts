import type { PipelineStep } from "../pipeline/types.js";

export function childOrder(children: PipelineStep[], escapeIds: Set<string>, runFirst: Set<string>): number[] {
  const indices = children.map((_, index) => index);
  const slots = indices.filter(index => escapeIds.has(children[index].id));
  const moved = [
    ...slots.filter(index => runFirst.has(children[index].id)),
    ...slots.filter(index => !runFirst.has(children[index].id)),
  ];
  return indices.map(index => escapeIds.has(children[index].id) ? moved[slots.indexOf(index)] : index);
}
