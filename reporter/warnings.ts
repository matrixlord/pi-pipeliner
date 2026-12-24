const CUT_OFF = "was cut off by the model's output limit";

const list = (value: any): any[] => (Array.isArray(value) ? value : []);

export function cutOffWarnings(results: any[], parent = ""): string[] {
  return results.flatMap((result) => {
    const name = `${parent}${String(result?.stepId).replace(/^iteration_(\d+)\./, "Iter $1: ")}`;
    return [
      ...(result?.cutOff === true ? [`  - ${name}: the answer ${CUT_OFF}`] : []),
      ...list(result?.cutOffSummaries).map((iteration) => `  - ${name}: the summary of iteration ${iteration} ${CUT_OFF}`),
      ...cutOffWarnings([...list(result?.childrenResults), ...list(result?.steps)], `${name} -> `),
    ];
  });
}
