import { expect } from 'vitest';

// Exact shape: no permission decision, no input rewrite and no other keys.
// The two PostToolUse checks read an output; every other hook reads a call.
export function expectGuardNotice(result: { code: number | null; stdout: string }, checked: 'call' | 'output' = 'call') {
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    systemMessage: `[ork-guards] Guard did not run. This ${checked} was not checked.`,
  });
}
