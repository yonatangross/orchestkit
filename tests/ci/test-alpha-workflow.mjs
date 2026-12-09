#!/usr/bin/env node
// Wiring checks for .github/workflows/alpha-bundles.yml and scripts/ci/alpha-sync.mjs.
// The behaviour of the script is tested in test-alpha-sync.mjs; this pins what a
// later edit must not quietly remove: the three triggers, the reconciler, the alarm
// condition, the App token, SHA-pinned actions, no forced ref update.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const wf = readFileSync(join(root, '.github/workflows/alpha-bundles.yml'), 'utf8');
const script = readFileSync(join(root, 'scripts/ci/alpha-sync.mjs'), 'utf8');
const code = (text) => text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}\n  ${err.message}`);
  }
}

check('triggers: push to main with paths, a schedule, and workflow_dispatch', () => {
  assert.match(wf, /^on:\n {2}push:\n {4}branches: \[main\]\n(?: {4}#[^\n]*\n)* {4}paths:/m);
  assert.match(wf, /^ {2}schedule:\n {4}- cron: '[^']+'/m);
  assert.match(wf, /^ {2}workflow_dispatch:/m);
  for (const p of ["'plugins/**'", "'src/hooks/**'", "'scripts/ci/alpha-sync.mjs'"]) assert.ok(wf.includes(p), `paths lack ${p}`);
});

check('every third-party action is pinned by a full 40 character sha', () => {
  const uses = [...code(wf).matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 3, 'expected checkout, setup-node and the app token');
  for (const u of uses) assert.match(u, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${u} is not pinned by sha`);
});

check('alpha is written with the Release Bot App token, never GITHUB_TOKEN', () => {
  assert.match(wf, /uses: actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(wf, /permission-contents: write/);
  const syncJob = wf.slice(wf.indexOf('  sync:'), wf.indexOf('  alarm:'));
  assert.ok(!/secrets\.GITHUB_TOKEN|github\.token/.test(syncJob), 'the sync job must not use the workflow token');
  assert.match(syncJob, /GH_TOKEN: \$\{\{ steps\.token\.outputs\.token \}\}/);
});

check('the alarm job runs when the sync fails or is cancelled', () => {
  const alarm = wf.slice(wf.indexOf('  alarm:'));
  assert.match(alarm, /needs: \[sync\]/);
  assert.match(alarm, /if: failure\(\) \|\| cancelled\(\)/);
  assert.match(alarm, /issues: write/);
});

check('the scheduled run compares first, heals on drift, and still fails the run', () => {
  assert.match(wf, /alpha-sync\.mjs[^\n]*--check/);
  assert.match(wf, /steps\.check\.outputs\.code == '3'/);
  assert.match(wf, /Fail on drift \(scheduled\)/);
});

check('runs are serialised and never cancelled mid-write', () => {
  assert.match(wf, /concurrency:\n {2}group: alpha-bundles\n {2}cancel-in-progress: false/);
});

check('the script never forces a ref and treats 401 and 403 as fatal', () => {
  // rmSync's own `force` option is not a ref update; every other `force: true` would be.
  const refCode = code(script).split('\n').filter((l) => !l.includes('rmSync')).join('\n');
  assert.ok(!/force:\s*true/.test(refCode), 'force: true found outside rmSync');
  assert.match(script, /'PATCH', `\/git\/refs\/heads\/\$\{branch\}`, \{ sha: commit\.sha, force: false \}/);
  assert.match(script, /res\.status === 401 \|\| res\.status === 403/);
});

console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
