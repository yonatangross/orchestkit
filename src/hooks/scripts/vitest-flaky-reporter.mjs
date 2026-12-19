// Vitest reporter that makes retried tests visible.
//
// CI runs the hook suite with `--retry 2`, so a test that fails and then passes
// on a retry ends green and nobody sees it. This reporter collects every test
// whose diagnostic() says `flaky` (it passed only on a retry) and, at the end of
// the run, prints one GitHub warning annotation per test plus a table in the job
// summary. It never changes the run's result.
//
// Use: npx vitest run --reporter=verbose --reporter=./scripts/vitest-flaky-reporter.mjs

import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';

// GitHub workflow command escaping: data escapes %, CR and LF; property values
// also escape : and ,.
export function escapeData(text) {
  return String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function escapeProperty(text) {
  return escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export function annotation({ file, name, retries }) {
  const times = retries === 1 ? 'retry' : 'retries';
  return `::warning file=${escapeProperty(file)},title=Flaky test::${escapeData(`${name} passed only after ${retries} ${times}`)}`;
}

export function summaryTable(flaky) {
  // Backslashes first, so an escaped pipe cannot be undone by a backslash before it.
  const cell = (s) => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, ' ');
  const rows = flaky.map((f) => `| ${cell(f.file)} | ${cell(f.name)} | ${f.retries} |`);
  return ['### Flaky tests (passed only on a retry)', '', '| File | Test | Retries |', '|---|---|---|', ...rows, ''].join('\n');
}

export default class FlakyReporter {
  constructor(options = {}) {
    this.flaky = [];
    this.root = options.root ?? process.env.GITHUB_WORKSPACE ?? process.cwd();
    this.write = options.write ?? ((line) => process.stdout.write(`${line}\n`));
    this.summaryPath = options.summaryPath ?? process.env.GITHUB_STEP_SUMMARY;
  }

  onTestCaseResult(testCase) {
    const diagnostic = testCase.diagnostic();
    if (!diagnostic?.flaky) return;
    this.flaky.push({
      file: relative(this.root, testCase.module.moduleId),
      name: testCase.fullName,
      retries: diagnostic.retryCount,
    });
  }

  // Reporting must never change the run's result: vitest awaits reporter
  // callbacks, so an exception here would fail a passing run. A failed write
  // is reported on stderr and dropped.
  onTestRunEnd() {
    if (this.flaky.length === 0) return;
    try {
      for (const f of this.flaky) this.write(annotation(f));
      if (this.summaryPath) appendFileSync(this.summaryPath, `${summaryTable(this.flaky)}\n`);
    } catch (error) {
      process.stderr.write(`vitest-flaky-reporter: could not write the flaky test report: ${error?.message ?? error}\n`);
    }
  }
}
