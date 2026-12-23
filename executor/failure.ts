export function failureText(result: any): string {
  if (result.modelError) return `failed: ${result.modelError}`;
  return result.failed ? "failed" : "returned no response from model";
}
