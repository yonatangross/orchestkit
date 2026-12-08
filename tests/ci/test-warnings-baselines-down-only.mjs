#!/usr/bin/env node
// tests/warnings-baselines.txt may only fall against the base.
//
// scripts/ci/ratchet-run.sh holds every job to the line of its category in this file, and the
// file is read from the PR checkout, so a PR could add N warnings and raise its own line by N in
// the same diff (the line is the only signal, and there is no CODEOWNERS file). This check
// compares the file with the base and fails on:
//   1. any category whose line went up, and
//   2. any rise of the TOTAL over all categories. A renamed category (Skills=190 to "Skills x"=690)
//      or a brand new one at any value is not a raise by rule 1, but it adds headroom, so the sum
//      catches it. A new category at 0 passes, and so does one paid for by lowering another line.
// A removed category is not a raise either (the wiring test in test-ratchet-run.mjs covers a
// category losing its ratchet).
//
// Which base: on a pull_request run in CI it is the event's base sha (github.event.pull_request.base.sha,
// read from GITHUB_EVENT_PATH, fetched by the ci.yml step), never the branch tip, and RATCHET_BASE_REF
// is IGNORED there (a workflow setting it to HEAD would compare the file with itself). Anywhere else it is
// RATCHET_BASE_REF, else origin/$GITHUB_BASE_REF, else origin/main. A base that cannot be read fails closed
// on a pull request in CI and is skipped (said out loud) everywhere else. A merge_group run has no
// pull_request event, so it falls back to origin/main and compares when that ref exists in the checkout,
// skipping only when it does not; the pull_request run of the same change is what enforces the gate.
// A label may appear on exactly one line: the ratchet reads the first line of a label, this check once
// read the last, so a repeated label is rejected outright.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REL = 'tests/warnings-baselines.txt';

// "<label>=<number>" lines, comments and blanks ignored. The label is everything before the LAST '='.
export const parseBaselines = text => {
  const map = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.lastIndexOf('=');
    assert.ok(i > 0, `unreadable baselines line: ${line}`);
    const value = Number(line.slice(i + 1));
    assert.ok(Number.isInteger(value) && value >= 0, `unreadable baselines count: ${line}`);
    const label = line.slice(0, i);
    // The ratchet (category_baseline in tests/run-all-tests.sh) reads the FIRST line of a label and this
    // check would read the LAST, so a repeated label lets a head hide a raise above the old line.
    assert.ok(!map.has(label), `repeated baselines label "${label}": a label must have exactly one line`);
    map.set(label, value);
  }
  return map;
};

const sum = map => [...map.values()].reduce((a, b) => a + b, 0);

// Every way the head loosens the base, as readable lines. Empty means it only fell or stayed.
export const loosened = (headText, baseText) => {
  const head = parseBaselines(headText);
  const base = parseBaselines(baseText);
  const problems = [];
  for (const [label, n] of head) {
    if (base.has(label) && n > base.get(label)) problems.push(`category "${label}" went from ${base.get(label)} to ${n}`);
  }
  if (sum(head) > sum(base)) {
    const added = [...head.keys()].filter(label => !base.has(label));
    problems.push(`the total over all categories went from ${sum(base)} to ${sum(head)}${added.length ? ` (new or renamed: ${added.map(l => `"${l}"=${head.get(l)}`).join(', ')})` : ''}`);
  }
  return problems;
};

// The base to compare with. `readEvent` returns the parsed pull_request event or throws.
export const resolveBase = (env, readEvent) => {
  const inPullRequestCi = env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'pull_request';
  if (inPullRequestCi) {
    let sha;
    try {
      sha = readEvent(env.GITHUB_EVENT_PATH)?.pull_request?.base?.sha;
    } catch {
      sha = undefined;
    }
    if (!/^[0-9a-f]{40}$/.test(sha ?? '')) return { ref: null, failClosed: 'the event has no readable pull_request.base.sha' };
    return { ref: sha, failClosed: null };
  }
  if (env.RATCHET_BASE_REF) return { ref: env.RATCHET_BASE_REF, failClosed: null };
  if (env.GITHUB_BASE_REF) return { ref: `origin/${env.GITHUB_BASE_REF}`, failClosed: null };
  return { ref: 'origin/main', failClosed: null };
};

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

try {
  // The comparison itself, on fixtures: every loosening must be caught, a control must pass.
  const base = 'Unit=0\nE2E=57\nSkills=190\n';
  check('control: an unchanged file loosens nothing', () => assert.deepEqual(loosened(base, base), []));
  check('one category up by one is caught, and named', () => {
    const p = loosened('Unit=1\nE2E=57\nSkills=190\n', base);
    assert.equal(p.length, 2);
    assert.match(p[0], /category "Unit" went from 0 to 1/);
    assert.match(p[1], /total over all categories went from 247 to 248/);
  });
  check('a raise hidden among drops is still caught by its category', () => {
    const p = loosened('Unit=0\nE2E=50\nSkills=191\n', base);
    assert.deepEqual(p, ['category "Skills" went from 190 to 191']);
  });
  check('a renamed category with +500 is caught by the total', () => {
    const p = loosened('Unit=0\nE2E=57\nSkills renamed=690\n', base);
    assert.equal(p.length, 1);
    assert.match(p[0], /total over all categories went from 247 to 747 \(new or renamed: "Skills renamed"=690\)/);
  });
  check('a brand new category at 9999 is caught by the total', () => {
    const p = loosened(`${base}Brand New=9999\n`, base);
    assert.equal(p.length, 1);
    assert.match(p[0], /went from 247 to 10246 \(new or renamed: "Brand New"=9999\)/);
  });
  check('passes: lower, a new category at 0, a rename at the same value, a new line paid for by a lower one, a removed category', () => {
    assert.deepEqual(loosened('Unit=0\nE2E=3\nSkills=190\n', base), []);
    assert.deepEqual(loosened(`${base}Brand New=0\n`, base), []);
    assert.deepEqual(loosened('Unit=0\nE2E=57\nSkills renamed=190\n', base), []);
    assert.deepEqual(loosened('Unit=0\nE2E=57\nSkills=180\nBrand New=10\n', base), []);
    assert.deepEqual(loosened('Unit=0\n', base), []);
  });
  check('a label read by its last =, and an unreadable count throws', () => {
    assert.deepEqual(loosened('Scorecard (advisory)=2\n', 'Scorecard (advisory)=1\n').length, 2);
    assert.throws(() => parseBaselines('Unit=many\n'));
  });
  check('a repeated label is rejected, in either order and in either file, with a clean control', () => {
    // The reviewer's plant: a higher line above the real one. The ratchet reads the first (500), this
    // check used to read the last (0) and pass.
    const plant = 'Static Analysis Suite=500\nStatic Analysis Suite=0\nE2E=57\n';
    const clean = 'Static Analysis Suite=0\nE2E=57\n';
    assert.throws(() => loosened(plant, clean), /repeated baselines label "Static Analysis Suite"/);
    assert.throws(() => loosened('Static Analysis Suite=0\nStatic Analysis Suite=500\nE2E=57\n', clean), /repeated baselines label/);
    assert.throws(() => loosened(clean, plant), /repeated baselines label/);
    assert.deepEqual(loosened(clean, clean), []);
  });

  // Which base is used. RATCHET_BASE_REF must not decide anything on a pull_request run in CI.
  const SHA = 'a'.repeat(40);
  const event = () => ({ pull_request: { base: { sha: SHA } } });
  const ci = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: '/event.json' };
  check('on a pull_request in CI the base is the event base sha and RATCHET_BASE_REF is ignored', () => {
    assert.deepEqual(resolveBase({ ...ci, RATCHET_BASE_REF: 'HEAD', GITHUB_BASE_REF: 'main' }, event), { ref: SHA, failClosed: null });
  });
  check('on a pull_request in CI an unreadable event or a bad sha fails closed', () => {
    assert.ok(resolveBase(ci, () => { throw new Error('ENOENT'); }).failClosed);
    assert.ok(resolveBase(ci, () => ({ pull_request: { base: { sha: 'HEAD' } } })).failClosed);
    assert.ok(resolveBase(ci, () => ({})).failClosed);
  });
  check('outside a pull_request run: RATCHET_BASE_REF, else origin/$GITHUB_BASE_REF, else origin/main', () => {
    assert.equal(resolveBase({ RATCHET_BASE_REF: 'abc' }, event).ref, 'abc');
    assert.equal(resolveBase({ GITHUB_BASE_REF: 'dev' }, event).ref, 'origin/dev');
    assert.equal(resolveBase({}, event).ref, 'origin/main');
    assert.equal(resolveBase({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'merge_group' }, event).ref, 'origin/main');
  });

  // The real file against the real base.
  const base0 = resolveBase(process.env, p => JSON.parse(readFileSync(p, 'utf8')));
  assert.equal(base0.failClosed, null, `the down-only check cannot run: ${base0.failClosed}`);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let baseText = null;
  try {
    git('rev-parse', '--verify', '--quiet', `${base0.ref}^{commit}`);
    try {
      baseText = git('show', `${base0.ref}:${REL}`);
    } catch {
      console.log(`  ok  ${REL} is new versus ${base0.ref}`);
    }
  } catch {
    if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'pull_request') {
      assert.fail(`base ${base0.ref} is not available in this PR checkout: the down-only check cannot run (fetch the base sha)`);
    }
    console.log(`  ok  base ${base0.ref} not found: down-only check skipped (it runs on pull requests in CI)`);
  }
  if (baseText !== null) {
    check(`${REL} did not loosen versus ${base0.ref}`, () => {
      const problems = loosened(readFileSync(path.join(root, REL), 'utf8'), baseText);
      assert.deepEqual(problems, [], `the warnings baselines only move down; versus ${base0.ref}: ${problems.join('; ')}. Fix the warnings instead of raising the line.`);
    });
  }
  console.log(`PASS: warnings baselines down-only (${passed} checks)`);
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
}
