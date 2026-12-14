// Run the shipped step with real Vitest, without installing packages or running the root suite.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const root = resolve(import.meta.dirname, '../..');
const hooks = join(root, 'src/hooks');
const yaml = createRequire(join(hooks, 'package.json'))('js-yaml');
const workflow = yaml.load(readFileSync(join(root, '.github/workflows/ci-report.yml'), 'utf8'));
const steps = workflow.jobs['generate-report'].steps;
const step = steps.find(s => s.id === 'tests');
const reportEnv = steps.find(s => s.id === 'report').env;

test('report, upload, same-repository comment and summary run after a failed gate', () => {
  assert.ok(!step['continue-on-error']);
  assert.equal(reportEnv.CI_TEST_GATE, '${{ steps.tests.outcome }}');
  assert.equal(reportEnv.CI_TEST_RESULTS, '${{ steps.tests.outputs.results }}');
  assert.equal(reportEnv.CI_COVERAGE, '${{ steps.tests.outputs.coverage }}');
  for (const name of ['Generate CI Report', 'Upload CI Report', 'Comment on PR', 'Job Summary']) {
    assert.match(steps.find(s => s.name === name).if, /!cancelled\(\)/);
  }
  assert.match(steps.find(s => s.name === 'Comment on PR').if, /head.repo.full_name == github.repository/);
});

for (const [arm, expected] of [['pass', 0], ['failures', 1], ['threshold', 1], ['zero', 1], ['crash', 17]]) {
  test(`Quality Report: ${arm}`, async t => {
    const cwd = mkdtempSync(join(tmpdir(), 'ork-report-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const dir = join(cwd, 'src/hooks');
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(hooks, 'node_modules'), join(dir, 'node_modules'), 'dir');
    const bin = join(cwd, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'bun'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'npm'), `#!/bin/bash
if [[ $1 == test ]]; then echo 'Total: 80 passed, 3 failed'; exit 9; fi
[[ $1 == run && $2 == test:coverage ]] || exit 99
[[ $ARM == crash ]] && exit 17
shift 2
if [[ $1 == -- ]]; then shift; fi
exec node node_modules/vitest/vitest.mjs run --coverage --maxWorkers=1 "$@"
`, { mode: 0o755 });
    writeFileSync(join(dir, 'vitest.config.mjs'), `export default {test:{globals:true,
      coverage:{provider:'v8',include:['sample.mjs'],reporter:['json-summary'],
        thresholds:{lines:${arm === 'threshold' || arm === 'zero' ? 100 : 0}}}}}`);
    writeFileSync(join(dir, 'sample.mjs'), 'export function sample() {\n  return 1;\n}\nexport function unused() {\n  return 2;\n}\n');
    const source = arm === 'zero' ? 'const sample = () => 1;' : "import { sample } from './sample.mjs';";
    writeFileSync(join(dir, 'sample.test.mjs'), `${source}
      describe('nested suite in one file', () => {
        test('pass', () => expect(sample()).toBe(1));
        test.skip('skipped fixture', () => {});
        for (let n = 0; n < 12; n++) test('case ' + n, () => expect(sample()).toBe(${arm === 'failures' ? 0 : 1}));
      });
    `);
    const output = join(cwd, 'outputs');
    writeFileSync(output, '');
    const env = { ...process.env, ARM: arm, PATH: bin + ':' + process.env.PATH, RUNNER_TEMP: cwd, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' };
    const run = spawnSync('bash', ['-e', '-c', step.run], { cwd, env, encoding: 'utf8' });
    assert.equal(run.status, expected, run.stdout + run.stderr);
    assert.match(run.stdout, /Total: 80 passed, 3 failed/);
    if (arm === 'failures') assert.match(run.stdout, /^::error /m, 'failing tests keep their annotations');
    const values = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
    if (arm === 'crash') {
      assert.equal(values.coverage, undefined);
    } else {
      const { passed, failed, skipped, fileCount } = JSON.parse(values.results);
      assert.deepEqual([passed, failed, skipped, fileCount], arm === 'failures' ? [1, 12, 1, 1] : [13, 0, 1, 1]);
      const summary = JSON.parse(readFileSync(join(dir, 'coverage/coverage-summary.json'), 'utf8')).total;
      const coverage = JSON.parse(values.coverage);
      for (const key of ['lines', 'functions', 'branches', 'statements']) assert.equal(coverage[key], summary[key].pct);
      assert.equal(coverage.lines, arm === 'zero' ? 0 : 50);
    }

    const report = spawnSync(process.execPath, [join(root, 'scripts/generate-ci-report.ts'), '--output', 'ci-report.html'], {
      cwd, encoding: 'utf8', env: {
        ...env, CI_TEST_RESULTS: values.results ?? '', CI_COVERAGE: values.coverage ?? '',
        CI_TEST_GATE: run.status ? 'failure' : 'success', CI_BUILD_STATUS: 'success',
        CI_COMMIT_SHA: 'fixture', CI_BRANCH: 'fixture', CI_LINT_RESULTS: '{"files":1,"errors":0,"warnings":0}',
        CI_SECURITY_RESULTS: '{"measured":true,"trees":1,"critical":0,"high":0,"medium":0,"low":0}',
      },
    });
    assert.equal(report.status, expected ? 1 : 0, report.stderr);
    const json = readFileSync(join(cwd, 'ci-report.json'), 'utf8');
    assert.equal(JSON.parse(json).overallStatus === 'failure', expected !== 0);
    assert.equal(JSON.parse(json).score < 60, expected !== 0);
    // Run the actual comment template against local data and a recording fake.
    let body;
    const issues = { listComments: () => ({ data: [] }), createComment: comment => { body = comment.body; } };
    const script = steps.find(s => s.name === 'Comment on PR').with.script;
    await runInNewContext(`(async () => { ${script} })()`, {
      require: () => ({ readFileSync: () => json }), github: { rest: { issues } },
      context: { repo: { owner: 'fixture', repo: 'fixture' }, issue: { number: 1 }, runId: 1 },
    });
    assert.match(body, expected ? /FAILURE/ : /13\/14 passed/);
    if (arm === 'failures') assert.match(body, /1\/14 passed.*12 failed/);
    if (arm === 'crash') assert.match(body, /Coverage .*not measured/);
    else if (arm === 'zero') assert.match(body, /Lines .* 0\.0%/);
    else assert.match(body, /Lines .*50\.0%/);
  });
}
