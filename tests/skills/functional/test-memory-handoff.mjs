#!/usr/bin/env node
// Manual handoff, snapshot locking and claim verification.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SNAPSHOT = join(ROOT, 'src/skills/memory/scripts/handoff-file.mjs');
const SKILL = join(ROOT, 'src/skills/memory/scripts/handoff.mjs');
const hook = await import(pathToFileURL(SNAPSHOT).href);
const skill = await import(pathToFileURL(SKILL).href);

const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'ork-handoff-')));
process.on('exit', () => rmSync(tempRoot, { recursive: true, force: true }));
let pass = 0;
let fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ok   ${name}`); } catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message.split('\n')[0]}`); }
}

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function makeRepo() {
  const dir = mkdtempSync(join(tempRoot, 'repo-'));
  sh(dir, 'init', '-q', '-b', 'feat/x');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 't');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

const handoffPath = (dir) => join(sh(dir, 'rev-parse', '--absolute-git-dir'), 'ork-handoff.md');

// ---- the claim checker, run against a fake live state -------------------------------------
const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const handoff = (over = {}) => ({
  keys: { branch: 'feat/x', head: SHA, event: 'SessionEnd', transcript: '/t/s.jsonl', session: 'sess-1234567', ...over.keys },
  dirty: ['src/gone.ts', 'src/here.ts'], commits: [`${OLD.slice(0, 7)} old commit`], tasks: [], note: '', ts: 1, ...over,
});
const fakeLive = (o = {}) => ({
  git: (args) => {
    if (args[0] === 'rev-parse' && args.includes('--verify')) return `${o.tip || SHA}\n`;
    if (args[0] === 'cat-file') return o.known && !o.known.some((k) => args[2].startsWith(k)) ? null : '';
    if (args[0] === 'merge-base') return o.ancestor === false ? null : '';
    return '';
  },
  gh: () => (o.gh === undefined ? '[]' : o.gh),
  exists: (p) => (o.files || ['src/here.ts', '/t/s.jsonl']).includes(p),
  tasks: () => null, readJson: () => null, listDir: () => [],
});
const marks = (cs) => Object.fromEntries(cs.map((c) => [c.text, c.mark]));

function assertStaleAndGone(check) {
  // a stale sha: the branch moved on to another commit
  const stale = check(handoff(), fakeLive({ tip: OLD }));
  assert.ok(stale.some((c) => c.mark === 'STALE' && /head aaaaaaaaaa/.test(c.text)), 'moved branch tip must be STALE');
  // an unknown sha: not in the repository any more
  const gone = check(handoff(), fakeLive({ known: [OLD.slice(0, 7)] }));
  assert.ok(gone.some((c) => c.mark === 'GONE' && /head aaaaaaaaaa/.test(c.text)), 'unknown head must be GONE');
  // a missing file
  const m = marks(check(handoff(), fakeLive()));
  assert.equal(m['file src/gone.ts'], 'GONE', 'missing file must be GONE');
  assert.equal(m['file src/here.ts'], 'LIVE', 'present file must be LIVE');
}

console.log('resume re-check');
await test('stale sha is STALE, unknown sha and missing file are GONE', () => assertStaleAndGone(skill.checkClaims));
await test('tip equal to the recorded head is LIVE', () => {
  assert.ok(skill.checkClaims(handoff(), fakeLive()).some((c) => c.mark === 'LIVE' && /still the tip/.test(c.text)));
});
await test('open PR whose head moved is STALE; no gh is STALE, not LIVE; no PR is GONE', () => {
  const moved = skill.checkClaims(handoff(), fakeLive({ gh: JSON.stringify([{ number: 7, headRefOid: OLD }]) }));
  assert.ok(moved.some((c) => c.mark === 'STALE' && /PR #7/.test(c.text)));
  const nogh = skill.checkClaims(handoff(), fakeLive({ gh: null }));
  assert.ok(nogh.some((c) => c.mark === 'STALE' && /not checked/.test(c.text)));
  assert.ok(skill.checkClaims(handoff(), fakeLive()).some((c) => c.mark === 'GONE' && /no open PR/.test(c.text)));
  const same = skill.checkClaims(handoff(), fakeLive({ gh: JSON.stringify([{ number: 7, headRefOid: SHA }]) }));
  assert.ok(same.some((c) => c.mark === 'LIVE' && /PR #7/.test(c.text)));
});

console.log('mutation: skip the re-check, the test must go red');
await test('with the re-check replaced by "everything LIVE" the same assertions fail', async () => {
  const src = readFileSync(SKILL, 'utf8');
  assert.ok(src.includes('export function checkClaims('), 'mutation point moved; update this test');
  const mutated = src.replace('export function checkClaims(', 'export function checkClaimsReal(')
    + '\nexport function checkClaims(h) { return [...h.dirty, ...h.commits, h.keys.head].map((t) => ({ mark: "LIVE", text: String(t) })); }\n';
  const dir = mkdtempSync(join(tmpdir(), 'ork-mutant-'));
  const file = join(dir, 'handoff-mutant.mjs');
  writeFileSync(file, mutated);
  const mut = await import(pathToFileURL(file).href);
  rmSync(dir, { recursive: true, force: true });
  assert.throws(() => assertStaleAndGone(mut.checkClaims), 'the mutant must be caught');
});

await test('manual handoff saves and refreshes the snapshot without hooks', () => {
  const cwd = makeRepo();
  for (const note of ['first note', 'updated note']) {
    execFileSync(process.execPath, [SKILL, 'note', note], { cwd });
    const data = hook.parseHandoff(readFileSync(handoffPath(cwd), 'utf8'));
    assert.equal(data.note, note);
    assert.equal(data.keys.head, sh(cwd, 'rev-parse', 'HEAD'));
    assert.equal(sh(cwd, 'status', '--porcelain'), '');
    sh(cwd, 'commit', '--allow-empty', '-qm', 'advance');
  }
});
await test('the shipped lock: a fresh lock of another writer is respected', () => {
  const gitDir = mkdtempSync(join(tempRoot, 'gitdir-'));
  const lock = join(gitDir, 'ork-handoff.md.lock');
  writeFileSync(lock, '');
  utimesSync(lock, new Date(Date.now() + 60000), new Date(Date.now() + 60000)); // cannot turn stale during the test
  assert.equal(hook.writeHandoff(gitDir, () => 'x', 1), 'skipped-locked');
  assert.equal(existsSync(join(gitDir, 'ork-handoff.md')), false);
  assert.ok(existsSync(lock), 'the lock of the other writer stays');
});
await test('a rewrite replaces the file, it never changes it in place', () => {
  const gitDir = mkdtempSync(join(tempRoot, 'gitdir-'));
  const file = join(gitDir, 'ork-handoff.md');
  const reader = join(gitDir, 'reader');
  assert.equal(hook.writeHandoff(gitDir, () => 'first', 1), 'written');
  linkSync(file, reader); // same file as a reader that opened it before the rewrite
  assert.equal(hook.writeHandoff(gitDir, () => 'second', 2), 'written');
  assert.equal(readFileSync(file, 'utf8'), 'second');
  assert.equal(readFileSync(reader, 'utf8'), 'first');
});
await test('render and parse round trip', () => {
  const snap = { branch: 'feat/x', sha: SHA, dirty: ['a b.txt', 'c.txt'], commits: ['abc1234 one', 'def5678 two'], tasks: [{ status: 'pending', subject: 'do it' }] };
  const h = hook.parseHandoff(hook.render(snap, { ts: 42, event: 'Stop', session: 'sess-1234567', transcript: '/t', note: 'n1\nn2' }));
  assert.deepEqual([h.keys.branch, h.keys.head, h.ts], ['feat/x', SHA, 42]);
  assert.deepEqual(h.dirty, snap.dirty);
  assert.deepEqual(h.commits, snap.commits);
  assert.deepEqual(h.tasks, snap.tasks);
  assert.equal(h.note, 'n1\nn2');
});
await test('git status v2 parser: branch, detached, rename, untracked, spaces', () => {
  const out = ['# branch.oid ' + SHA, '# branch.head (detached)', `1 .M N... 100644 100644 100644 ${SHA} ${SHA} dir/with space.txt`,
    `2 R. N... 100644 100644 100644 ${SHA} ${SHA} R100 new.txt`, 'old.txt', '? loose.txt', ''].join('\0');
  const s = hook.parseStatusV2(out);
  assert.equal(s.branch, 'HEAD');
  assert.equal(s.sha, SHA);
  assert.deepEqual(s.dirty, ['dir/with space.txt', 'loose.txt', 'new.txt']);
});

console.log(`\n${pass} ok, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
