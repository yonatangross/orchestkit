#!/usr/bin/env node
// tests/warnings-baselines.txt may only fall against the base branch.
//
// scripts/ci/ratchet-run.sh holds every job to the line of its category in this file, and the
// file is read from the PR checkout, so a PR could add N warnings and raise its own line by N in
// the same diff (the line is the only signal, and CODEOWNERS does not cover it). This check
// compares each category with the same line on the base ref and fails on any increase. A category
// that is new on this branch is not a raise; a category removed on this branch is not a raise
// either (the wiring test in test-ratchet-run.mjs covers a category losing its ratchet).
//
// Base ref: RATCHET_BASE_REF, else origin/$GITHUB_BASE_REF, else origin/main. A missing base
// fails closed on a pull_request run in CI and is skipped (said out loud) everywhere else.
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
    map.set(line.slice(0, i), value);
  }
  return map;
};

// Categories whose line went up versus the base: [[label, base, head], ...].
export const raised = (headText, baseText) => {
  const head = parseBaselines(headText);
  const base = parseBaselines(baseText);
  return [...head].filter(([label, n]) => base.has(label) && n > base.get(label)).map(([label, n]) => [label, base.get(label), n]);
};

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

try {
  // The comparison itself, on fixtures: a raise must be caught, equal and lower must pass.
  const base = 'Unit=0\nE2E=57\nSkills=190\n';
  check('control: an unchanged file is not a raise', () => assert.deepEqual(raised(base, base), []));
  check('one category up by one is caught, and named', () => {
    assert.deepEqual(raised('Unit=1\nE2E=57\nSkills=190\n', base), [['Unit', 0, 1]]);
  });
  check('a raise hidden among drops is still caught', () => {
    assert.deepEqual(raised('Unit=0\nE2E=50\nSkills=191\n', base), [['Skills', 190, 191]]);
  });
  check('lower passes, a new category passes, a removed category passes', () => {
    assert.deepEqual(raised('Unit=0\nE2E=3\nSkills=190\nNew Cat=4\n', base), []);
    assert.deepEqual(raised('Unit=0\n', base), []);
  });
  check('a label with an equals sign or spaces is read by its last =', () => {
    assert.deepEqual(raised('Skill Efficiency Scorecard (advisory)=2\n', 'Skill Efficiency Scorecard (advisory)=1\n'), [['Skill Efficiency Scorecard (advisory)', 1, 2]]);
  });
  check('an unreadable count throws rather than passing', () => {
    assert.throws(() => parseBaselines('Unit=many\n'));
  });

  // The real file against the real base.
  const baseRef = process.env.RATCHET_BASE_REF
    || (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/main');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let baseText = null;
  try {
    git('rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`);
    try {
      baseText = git('show', `${baseRef}:${REL}`);
    } catch {
      console.log(`  ok  ${REL} is new versus ${baseRef}`);
    }
  } catch {
    if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'pull_request') {
      assert.fail(`base ref ${baseRef} is not available in this PR checkout: the down-only check cannot run (fetch the base branch)`);
    }
    console.log(`  ok  base ref ${baseRef} not found: down-only check skipped (it runs on pull requests in CI)`);
  }
  if (baseText !== null) {
    check(`${REL} did not rise versus ${baseRef}`, () => {
      const up = raised(readFileSync(path.join(root, REL), 'utf8'), baseText);
      assert.deepEqual(up, [], `the warnings baselines only move down; raised versus ${baseRef} (category, base, head): ${JSON.stringify(up)}. Fix the warnings instead of raising the line.`);
    });
  }
  console.log(`PASS: warnings baselines down-only (${passed} checks)`);
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
}
