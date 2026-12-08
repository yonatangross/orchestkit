#!/usr/bin/env node
// Controls for scripts/ci/ratchet-run.sh, the per-job warnings ratchet (test diet wave 2).
//
// The required "Agents & Skills" job used to re-run the full suite only to count warnings.
// Each job now holds the category it ran to its own line of tests/warnings-baselines.txt.
// That is only worth having if the ratchet still bites, so this test checks three things:
//   A. the wrapper's verdicts on fixture baselines (every outcome has a case that must fail,
//      and a passing control proves the cases are not vacuous),
//   B. the CI shape probe: for EVERY line of the real baselines file, a count one above it fails
//      and a count one below it fails, while the exact count passes,
//   C. the wiring: every category of tests/run-all-tests.sh is wrapped in exactly one ci.yml
//      step with the right directory, every run-tests.sh call in ci.yml is wrapped, and nothing in
//      ci.yml runs the full suite again.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// A fixed repo-relative path run with cwd at the repo root: nothing here is an absolute path that
// an environment variable could change (CodeQL js/shell-command-injection-from-environment, alert 465).
const wrapper = 'scripts/ci/ratchet-run.sh';
const work = mkdtempSync(path.join(tmpdir(), 'ork-ratchet-run.'));
let passed = 0;

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const strip = text => text.replace(/\x1b\[[0-9;]*m/g, '');
const baselinesFile = (name, body) => {
  const file = path.join(work, name);
  writeFileSync(file, body);
  return file;
};
// Run the wrapper on a command that prints `output` (and exits with `exit`).
const run = ({ label, output, exit = 0, advisory = false, baselines, env = {} }) => {
  const args = [wrapper, ...(advisory ? ['--advisory'] : []), label, 'bash', '-c', 'printf \'%b\' "$1"; exit "$2"', 'cmd', output, String(exit)];
  const r = spawnSync('bash', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ORK_WARNINGS_BASELINES_FILE: baselines, ...env } });
  return { status: r.status, out: strip(r.stdout + r.stderr) };
};
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};
const runLines = n => Array.from({ length: n }, (_, i) => `[RUN] tests/skills/t${i}.sh\\n`).join('');

try {
  // ---------------------------------------------------------------- A. fixture verdicts
  const fx = baselinesFile('fx.txt', 'Unit=0\nE2E=3\nSkills=2\nCI Meta=0\n');
  const fxSkills0 = baselinesFile('fx-skills0.txt', 'Skills=0\n');

  check('A1 control: a count at its line passes (the cases below are not vacuous)', () => {
    const r = run({ label: 'Unit', output: 'Warnings: 0\\n', baselines: fx });
    assert.equal(r.status, 0, r.out);
    const e = run({ label: 'E2E', output: 'Warnings: 3\\n', baselines: fx });
    assert.equal(e.status, 0, e.out);
  });
  check('A2 one warning above the line fails and says GREW', () => {
    const r = run({ label: 'Unit', output: 'Warnings: 1\\n', baselines: fx });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /GREW in category Unit/);
  });
  check('A3 a colour-coded warning line still counts', () => {
    const r = run({ label: 'Unit', output: '\\033[1;33mWarnings:\\033[0m 1\\n', baselines: fx });
    assert.equal(r.status, 1, r.out);
  });
  check('A4 a count below the line fails (slack under a line lets warnings grow back)', () => {
    const r = run({ label: 'E2E', output: 'Warnings: 2\\n', baselines: fx });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /BELOW the baseline in category E2E/);
  });
  check('A5 a category without a line fails closed', () => {
    const r = run({ label: 'Brand New', output: 'Warnings: 0\\n', baselines: fx });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /NO BASELINE in category Brand New/);
  });
  check('A6 a missing baselines file fails closed', () => {
    const r = run({ label: 'Unit', output: 'Warnings: 0\\n', baselines: path.join(work, 'absent.txt') });
    assert.equal(r.status, 1, r.out);
  });
  check('A7 a warning line without a number fails (unreadable is not a pass)', () => {
    const r = run({ label: 'Unit', output: 'Warnings: many\\n', baselines: fx });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /UNREADABLE in category Unit/);
  });
  check('A8 a failing command keeps its own exit status', () => {
    const r = run({ label: 'Unit', output: 'Warnings: 0\\n', exit: 7, baselines: fx });
    assert.equal(r.status, 7, r.out);
  });
  check('A9 advisory: a failing command is tolerated, a grown count is not', () => {
    const tolerated = run({ label: 'Unit', output: 'Warnings: 0\\n', exit: 7, advisory: true, baselines: fx });
    assert.equal(tolerated.status, 0, tolerated.out);
    const grown = run({ label: 'Unit', output: 'Warnings: 1\\n', exit: 7, advisory: true, baselines: fx });
    assert.equal(grown.status, 1, grown.out);
  });
  check('A10 Skills floor: too few tests, and zero warnings counted, both fail', () => {
    const ok = run({ label: 'Skills', output: `${runLines(101)}Warnings: 2\\n`, baselines: fx });
    assert.equal(ok.status, 0, ok.out);
    const edge = run({ label: 'Skills', output: `${runLines(100)}Warnings: 2\\n`, baselines: fx });
    assert.equal(edge.status, 1, edge.out);
    assert.match(edge.out, /Skills run floor: only 100 tests ran \(expected at least 101\)/);
    const few = run({ label: 'Skills', output: `${runLines(5)}Warnings: 2\\n`, baselines: fx });
    assert.equal(few.status, 1, few.out);
    assert.match(few.out, /Skills run floor: only 5 tests ran/);
    const none = run({ label: 'Skills', output: `${runLines(101)}Warnings: 0\\n`, baselines: fxSkills0 });
    assert.equal(none.status, 1, none.out);
    assert.match(none.out, /0 warnings were counted/);
  });
  check('A11 an unreadable counter source fails (never a silent pass)', () => {
    const r = run({ label: 'Unit', output: 'Warnings: 0\\n', baselines: fx, env: { ORK_RATCHET_SOURCE: path.join(work, 'no-such-runner.sh') } });
    assert.notEqual(r.status, 0, r.out);
  });

  // ------------------------------------------------ B. the real baselines, CI shape
  const lines = readFileSync(path.join(root, 'tests/warnings-baselines.txt'), 'utf8')
    .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const real = lines.map(l => { const i = l.lastIndexOf('='); return [l.slice(0, i), Number(l.slice(i + 1))]; });
  assert.ok(real.length >= 25, `expected the 25 category lines, got ${real.length}`);
  const realFile = path.join(root, 'tests/warnings-baselines.txt');
  check(`B1 each of the ${real.length} real categories: at its line passes, one above fails, one below fails`, () => {
    for (const [label, base] of real) {
      const body = n => `${label === 'Skills' ? runLines(101) : ''}Warnings: ${n}\\n`;
      const at = run({ label, output: body(base), baselines: realFile });
      assert.equal(at.status, 0, `${label} at its line (${base}) must pass:\n${at.out}`);
      const up = run({ label, output: body(base + 1), baselines: realFile });
      assert.equal(up.status, 1, `${label} one above its line must fail:\n${up.out}`);
      assert.match(up.out, new RegExp(`GREW in category ${escapeRegExp(label)}`));
      if (base > 0) {
        const down = run({ label, output: body(base - 1), baselines: realFile });
        assert.equal(down.status, 1, `${label} one below its line must fail:\n${down.out}`);
      }
    }
  });

  // ------------------------------------------------------------ C. the wiring in ci.yml
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8').split('\n');
  const runner = readFileSync(path.join(root, 'tests/run-all-tests.sh'), 'utf8');
  const wraps = [];
  for (const line of ci) {
    if (line.trim().startsWith('#')) continue;
    const m = line.match(/ratchet-run\.sh (?:--advisory )?(?:"([^"]+)"|([^\s"]+)) (.*)$/);
    if (m) wraps.push({ label: m[1] ?? m[2], rest: m[3], line });
  }
  const categories = [...runner.matchAll(/^\s+(?:ORK_[A-Z_]+=\S+ )?run_dir "([^"]+)" "([^"]+)"$/gm)].map(m => ({ label: m[1], dir: m[2] }));
  const scripts = [...runner.matchAll(/^\s+run_script "([^"]+)" /gm)].map(m => m[1]);
  assert.ok(categories.length >= 22, `expected the run_dir categories, got ${categories.length}`);

  check('C1 every run_dir category is wrapped in exactly one ci.yml step, on its own directory', () => {
    for (const { label, dir } of categories) {
      const hits = wraps.filter(w => w.label === label);
      assert.equal(hits.length, 1, `category "${label}" must be wrapped exactly once in ci.yml, found ${hits.length}`);
      assert.ok(hits[0].rest.includes(`tests/${dir} `), `category "${label}" must run tests/${dir}: ${hits[0].line.trim()}`);
    }
  });
  check('C2 the script categories (lint, scorecard) are wrapped exactly once', () => {
    for (const label of scripts) {
      assert.equal(wraps.filter(w => w.label === label).length, 1, `script category "${label}" must be wrapped exactly once`);
    }
  });
  check('C3 the wrapped labels are exactly the baselines file labels (no category without a line, none unused)', () => {
    const wrapped = new Set(wraps.map(w => w.label));
    const baseLabels = new Set(real.map(([label]) => label));
    assert.deepEqual([...wrapped].sort(), [...baseLabels].sort());
  });
  check('C4 no run-tests.sh call in ci.yml escapes the ratchet', () => {
    const bare = ci.filter(l => !l.trim().startsWith('#') && /run-tests\.sh tests\//.test(l) && !/ratchet-run\.sh/.test(l));
    assert.deepEqual(bare, []);
  });
  check('C5 nothing in ci.yml runs the full suite again', () => {
    const full = ci.filter(l => !l.trim().startsWith('#') && /run-all-tests\.sh/.test(l));
    assert.deepEqual(full, []);
  });
  console.log(`PASS: ratchet-run (${passed} groups)`);
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
