/** Type surface for bin/normalize-input.mjs. */
export function isValidPath(s: unknown): s is string;
export function normalizeInput(
  input: Record<string, unknown>,
  runner: { hookName: string; pluginRoot: string },
): Record<string, unknown>;
