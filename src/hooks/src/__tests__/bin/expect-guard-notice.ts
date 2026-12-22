import { expect } from 'vitest';

// Exact shape: no permission decision, no input rewrite and no other keys.
export function expectGuardNotice(result: { code: number | null; stdout: string }) {
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    systemMessage: '[ork-guards] Guard did not run. Claude Code permissions still apply.',
  });
}
