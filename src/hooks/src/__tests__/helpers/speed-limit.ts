import { expect } from 'vitest';

/** Instrumentation changes CPU and wall time. Keep every command and verdict in both runs. */
export function expectUnderMs(elapsed: number, limit: number): void {
  if (process.env.ORK_VITEST_COVERAGE === '1') {
    process.stderr.write(`Coverage: skipping only the ${limit} ms speed assertion for ${expect.getState().currentTestName}\n`);
    return;
  }
  expect(elapsed).toBeLessThan(limit);
}
