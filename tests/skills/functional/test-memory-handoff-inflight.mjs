#!/usr/bin/env node
// Tests for the In flight re-check in /ork:memory resume (src/skills/memory/scripts/handoff.mjs):
// parseInFlight reads the conductor STATE.md table, findStatePath locates it, checkInFlight marks
// each row LIVE, STALE or GONE against a remote, and a MUTATION run with the check replaced by
// "everything LIVE" must fail the same assertions.
//
// Run: node tests/skills/functional/test-memory-handoff-inflight.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const skill = await import(pathToFileURL(join(ROOT, 'src/skills/memory/scripts/handoff.mjs')).href);

let pass = 0;
let fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log(`  ok   ${name}`); } catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message.split('\n')[0]}`); }
}

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const STATE = [
  '# STATE', '', '## Rules learned', '- x', '',
  '## In flight',
  '| Job id | Lane | Branch | Sha (40) | State | Source command | Next step |',
  '|---|---|---|---|---|---|---|',
  `| j-live | l1 | feat/live | ${SHA_A} | folded | \`git ls-remote\` | none |`,
  `| j-moved | l2 | feat/moved | ${SHA_A} | review | \`git ls-remote\` | none |`,
  `| j-gone | l3 | feat/gone | ${SHA_B} | running | \`git ls-remote\` | none |`,
  '| <job-id> | <where> | <branch> | <sha> | <state> | x | y |',
  '', '## Waiting on the operator', `| fake | row | feat/not-in-table | ${SHA_A} |`, '',
].join('\n');

// A fake remote: feat/live at SHA_A, feat/moved at SHA_B, feat/gone absent.
const fakeLive = (offline = false) => ({
  git: (args) => {
    if (offline) return null;
    if (args[0] !== 'ls-remote') return null;
    const b = args[3];
    if (b === 'feat/live') return `${SHA_A}\trefs/heads/feat/live\n`;
    if (b === 'feat/moved') return `${SHA_B}\trefs/heads/feat/moved\n`;
    return '';
  },
});

function run(check) {
  return check(skill.parseInFlight(STATE), fakeLive()).map((c) => c.mark);
}

test('parseInFlight reads real rows, skips the template row and other tables', () => {
  const rows = skill.parseInFlight(STATE);
  assert.deepEqual(rows.map((r) => r.branch), ['feat/live', 'feat/moved', 'feat/gone']);
  assert.equal(rows[0].job, 'j-live');
  assert.equal(rows[0].sha, SHA_A);
});

test('parseInFlight returns nothing without an In flight section or without a sha column', () => {
  assert.deepEqual(skill.parseInFlight('# STATE\n\n## Log\n- x\n'), []);
  assert.deepEqual(skill.parseInFlight('## In flight\n| Job | Lane |\n|---|---|\n| a | b |\n'), []);
});

test('checkInFlight marks LIVE, STALE and GONE', () => {
  assert.deepEqual(run(skill.checkInFlight), ['LIVE', 'STALE', 'GONE']);
});

test('checkInFlight says STALE, never LIVE, when the remote cannot be read', () => {
  const marks = skill.checkInFlight(skill.parseInFlight(STATE), fakeLive(true)).map((c) => c.mark);
  assert.deepEqual(marks, ['STALE', 'STALE', 'STALE']);
});

test('checkInFlight on a real remote: a pushed branch is LIVE, a moved one STALE, a missing one GONE', () => {
  const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const base = mkdtempSync(join(tmpdir(), 'ork-inflight-'));
  const remote = join(base, 'remote.git');
  const work = join(base, 'work');
  sh(base, 'init', '-q', '--bare', remote);
  sh(base, 'init', '-q', '-b', 'main', work);
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false']]) sh(work, 'config', k, v);
  writeFileSync(join(work, 'a'), '1');
  sh(work, 'add', '.');
  sh(work, 'commit', '-q', '-m', 'one');
  const first = sh(work, 'rev-parse', 'HEAD');
  sh(work, 'remote', 'add', 'origin', remote);
  sh(work, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/live');
  sh(work, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/moved');
  writeFileSync(join(work, 'a'), '2');
  sh(work, 'commit', '-q', '-am', 'two');
  sh(work, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/moved');
  const live = skill.liveEnv(work);
  const rows = [
    { job: 'a', branch: 'feat/live', sha: first },
    { job: 'b', branch: 'feat/moved', sha: first },
    { job: 'c', branch: 'feat/gone', sha: first },
  ];
  assert.deepEqual(skill.checkInFlight(rows, live).map((c) => c.mark), ['LIVE', 'STALE', 'GONE']);
});

test('findStatePath uses the path named in the note, or ORK_CONDUCT_STATE, and nothing else', () => {
  const exists = (p) => p === '/w/STATE.md' || p === '/e/STATE.md';
  assert.equal(skill.findStatePath('conductor: read /w/STATE.md In flight, then run a beat', {}, exists), '/w/STATE.md');
  assert.equal(skill.findStatePath('no path here', { ORK_CONDUCT_STATE: '/e/STATE.md' }, exists), '/e/STATE.md');
  assert.equal(skill.findStatePath('read /missing/STATE.md', {}, exists), null);
  assert.equal(skill.findStatePath('', {}, exists), null);
});

// MUTATION: with the re-check replaced by "everything LIVE", the marks assertion must fail.
test('mutation: an everything-LIVE check fails the marks assertion', () => {
  const allLive = (rows) => rows.map((r) => ({ mark: 'LIVE', text: r.branch }));
  assert.throws(() => assert.deepEqual(run(allLive), ['LIVE', 'STALE', 'GONE']));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
