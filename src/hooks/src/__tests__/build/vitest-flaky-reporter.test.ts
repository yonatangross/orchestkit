import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs reporter, no type declarations
import FlakyReporter, { annotation, escapeData, escapeProperty } from '../../../scripts/vitest-flaky-reporter.mjs';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function testCase(moduleId: string, fullName: string, flaky: boolean, retryCount: number) {
  return { module: { moduleId }, fullName, diagnostic: () => ({ flaky, retryCount }) };
}

describe('vitest flaky reporter', () => {
  it('warns once per test that passed only on a retry, and writes a summary table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'flaky-reporter-'));
    dirs.push(dir);
    const summaryPath = join(dir, 'summary.md');
    const lines: string[] = [];
    const reporter = new FlakyReporter({ root: '/repo', write: (l: string) => lines.push(l), summaryPath });

    reporter.onTestCaseResult(testCase('/repo/src/hooks/src/__tests__/a.test.ts', 'suite > flaky one', true, 1));
    reporter.onTestCaseResult(testCase('/repo/src/hooks/src/__tests__/b.test.ts', 'suite > stable', false, 0));
    reporter.onTestRunEnd();

    expect(lines).toEqual([
      '::warning file=src/hooks/src/__tests__/a.test.ts,title=Flaky test::suite > flaky one passed only after 1 retry',
    ]);
    const summary = readFileSync(summaryPath, 'utf8');
    expect(summary).toContain('| src/hooks/src/__tests__/a.test.ts | suite > flaky one | 1 |');
    expect(summary).not.toContain('stable');
  });

  it('prints nothing and writes no summary when no test was flaky', () => {
    const lines: string[] = [];
    const reporter = new FlakyReporter({ root: '/repo', write: (l: string) => lines.push(l), summaryPath: undefined });
    reporter.onTestCaseResult(testCase('/repo/x.test.ts', 'ok', false, 0));
    reporter.onTestRunEnd();
    expect(lines).toEqual([]);
  });

  it('escapes workflow command characters so a test name cannot inject a command', () => {
    expect(escapeData('a%b\r\nc')).toBe('a%25b%0D%0Ac');
    expect(escapeProperty('x:y,z')).toBe('x%3Ay%2Cz');
    const line = annotation({ file: 'f.ts', name: 'evil\n::error::boom', retries: 2 });
    expect(line.split('\n')).toHaveLength(1);
    expect(line).toContain('evil%0A::error::boom passed only after 2 retries');
  });
});
