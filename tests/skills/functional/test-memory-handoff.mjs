#!/usr/bin/env node
// Tests for the automatic session handoff: src/hooks/bin/handoff.mjs (the hook script)
// and src/skills/memory/scripts/handoff.mjs (/ork:memory resume and handoff).
//
// Covers: the file lands in the git dir and never in git status; opt-out and non-git write
// nothing; Stop writes only on change; SessionStart prints one fresh line or nothing;
// two writers racing keep the newer timestamp; resume marks a stale sha STALE and a missing
// file GONE; and a MUTATION run: with the re-check replaced by "everything LIVE" the same
// assertions must fail, otherwise the test proves nothing.
//
// Run: node tests/skills/functional/test-memory-handoff.mjs

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SHIPPED_HOOK = join(ROOT, 'src/hooks/bin/handoff.mjs');
const SKILL = join(ROOT, 'src/skills/memory/scripts/handoff.mjs');
const hook = await import(pathToFileURL(SHIPPED_HOOK).href);
const skill = await import(pathToFileURL(SKILL).href);

// The hook gives up after 200 ms of reads, 60 ms on the lock or 150 ms at session start, so that it never holds up a session.
// Git alone takes longer on a busy machine, and then a write is lost by design. Each test
// that starts the script therefore runs a copy with longer limits. Nothing else differs.
// realpath: the script runs main() only when argv[1] equals its own resolved path.
const copyDir = realpathSync(mkdtempSync(join(tmpdir(), 'ork-handoff-hook-')));
process.on('exit', () => rmSync(copyDir, { recursive: true, force: true }));
const HOOK = join(copyDir, 'handoff.mjs');
let hookSource = readFileSync(SHIPPED_HOOK, 'utf8');
const LIMITS = [
  ['const BUDGET_MS = 200;', 'const BUDGET_MS = 30000;'],
  ['const LOCK_WAIT_MS = 60;', 'const LOCK_WAIT_MS = 30000;'],
  ["'HEAD'], cwd, 150);", "'HEAD'], cwd, 30000);"],
];
for (const [limit, longer] of LIMITS) {
  assert.equal(hookSource.split(limit).length, 2, `the hook must hold "${limit}" once`);
  hookSource = hookSource.replace(limit, longer);
}
writeFileSync(HOOK, hookSource);

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ok   ${name}`); } catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message.split('\n')[0]}`); }
}

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'ork-handoff-'));
  sh(dir, 'init', '-q', '-b', 'feat/x');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 't');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

function runHook(mode, cwd, input = {}, env = {}) {
  return spawnSync('node', [HOOK, mode], {
    cwd, encoding: 'utf8', input: JSON.stringify({ cwd, ...input }), env: { ...process.env, ...env },
  });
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

console.log('hook script');
await test('SessionEnd writes into the git dir, never into the work tree', () => {
  const dir = makeRepo();
  writeFileSync(join(dir, 'untracked-secret.txt'), 'TOPSECRET-VALUE\n');
  assert.equal(existsSync(handoffPath(dir)), false, 'control: no file before the hook runs');
  const r = runHook('write', dir, { hook_event_name: 'SessionEnd', session_id: 'sess-1234567', transcript_path: '/t/s.jsonl' }, { SOME_SECRET: 'ENVSECRET-123' });
  assert.equal(r.status, 0);
  const text = readFileSync(handoffPath(dir), 'utf8');
  assert.match(text, /^branch: feat\/x$/m);
  assert.match(text, new RegExp(`^head: ${sh(dir, 'rev-parse', 'HEAD')}$`, 'm'));
  assert.match(text, /^- untracked-secret\.txt$/m, 'dirty file name is listed');
  assert.ok(!text.includes('TOPSECRET-VALUE'), 'file content must never be recorded');
  assert.ok(!text.includes('ENVSECRET-123'), 'env values must never be recorded');
  assert.match(text, /^resume: claude --resume sess-1234567$/m);
  assert.equal(sh(dir, 'status', '--porcelain'), '?? untracked-secret.txt', 'the handoff file is not in git status');
});
await test('opt-out and non-git directories write nothing', () => {
  const dir = makeRepo();
  runHook('write', dir, { hook_event_name: 'SessionEnd' }, { ORK_HANDOFF: '0' });
  assert.equal(existsSync(handoffPath(dir)), false);
  const plain = mkdtempSync(join(tmpdir(), 'ork-nogit-'));
  const r = runHook('write', plain, { hook_event_name: 'SessionEnd' });
  assert.equal(r.status, 0);
  assert.equal(readdirSafe(plain).length, 0);
});
await test('a hook script failure never blocks: bad stdin still exits 0', () => {
  const r = spawnSync('node', [HOOK, 'write'], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
});
await test('Stop writes only when branch, sha or the dirty list changed', () => {
  const dir = makeRepo();
  const stop = (n) => runHook('write', dir, { hook_event_name: 'Stop' }, { ORK_HANDOFF_NOW: String(n) });
  stop(1000);
  const first = readFileSync(handoffPath(dir), 'utf8');
  stop(2000);
  assert.equal(readFileSync(handoffPath(dir), 'utf8'), first, 'unchanged state: no rewrite');
  writeFileSync(join(dir, 'b.txt'), 'x\n');
  stop(3000);
  assert.match(readFileSync(handoffPath(dir), 'utf8'), /^written_ms: 3000$/m, 'changed dirty list: rewritten');
});
await test('SessionStart prints one line for a fresh file on this branch, nothing otherwise', () => {
  const dir = makeRepo();
  assert.equal(runHook('inject', dir).stdout, '', 'control: no file, no output');
  runHook('write', dir, { hook_event_name: 'SessionEnd' });
  const out = runHook('inject', dir).stdout;
  const ctx = JSON.parse(out).hookSpecificOutput;
  assert.equal(ctx.hookEventName, 'SessionStart');
  assert.match(ctx.additionalContext, /^Handoff from \d+ min ago on feat\/x: run \/ork:memory resume$/);
  assert.ok(Buffer.byteLength(out) < 250, `injected bytes ${Buffer.byteLength(out)}`);
  sh(dir, 'checkout', '-q', '-b', 'feat/y');
  assert.equal(runHook('inject', dir).stdout, '', 'another branch: nothing');
  sh(dir, 'checkout', '-q', 'feat/x');
  rmSync(handoffPath(dir), { force: true }); // a newer file would make the older write below a skip
  runHook('write', dir, { hook_event_name: 'SessionEnd' }, { ORK_HANDOFF_NOW: String(Date.now() - 25 * 3600 * 1000) });
  assert.equal(runHook('inject', dir).stdout, '', 'older than 24 h: nothing');
  assert.equal(runHook('inject', dir, {}, { ORK_HANDOFF: 'off' }).stdout, '', 'opted out: nothing');
});
await test('two writers racing: the newer timestamp wins, the file is never torn', async () => {
  const dir = makeRepo();
  const lateOlder = 5000;
  const newer = 9000;
  for (let i = 0; i < 25; i++) {
    rmSync(handoffPath(dir), { force: true });
    const w = (ev, ts) => new Promise((res) => {
      const p = spawn('node', [HOOK, 'write'], { cwd: dir, env: { ...process.env, ORK_HANDOFF_NOW: String(ts) }, stdio: ['pipe', 'ignore', 'ignore'] });
      p.stdin.end(JSON.stringify({ cwd: dir, hook_event_name: ev }));
      p.on('close', res);
    });
    // alternate which writer starts first, so both orders are exercised
    await Promise.all(i % 2 ? [w('SessionEnd', newer), w('PreCompact', lateOlder)] : [w('PreCompact', lateOlder), w('SessionEnd', newer)]);
    const h = hook.parseHandoff(readFileSync(handoffPath(dir), 'utf8'));
    assert.equal(h.ts, newer, `round ${i}: newer SessionEnd must win, got ${h.ts}`);
    assert.match(h.keys.event, /^SessionEnd/);
    assert.ok(h.keys.head && h.keys.branch, 'file is complete');
  }
});
await test('the shipped time limit: reads that take too long are reported as over', () => {
  const dir = makeRepo();
  assert.equal(hook.BUDGET_MS, 200);
  assert.equal(hook.gather(dir, Date.now(), 30000).over, false);
  const late = hook.gather(dir, Date.now() - 10000);
  assert.ok(late === null || late.over, 'a late read must not count as complete');
});
await test('a late older write is skipped, not applied', () => {
  const dir = makeRepo();
  runHook('write', dir, { hook_event_name: 'SessionEnd' }, { ORK_HANDOFF_NOW: '9000' });
  runHook('write', dir, { hook_event_name: 'PreCompact' }, { ORK_HANDOFF_NOW: '5000' });
  const h = hook.parseHandoff(readFileSync(handoffPath(dir), 'utf8'));
  assert.equal(h.ts, 9000);
  assert.match(h.keys.event, /^SessionEnd/);
});
await test('a human note survives an automatic rewrite', () => {
  const dir = makeRepo();
  runHook('write', dir, { hook_event_name: 'SessionEnd' }, { ORK_HANDOFF_NOW: '1000' });
  const file = handoffPath(dir);
  writeFileSync(file, skill.setNote(readFileSync(file, 'utf8'), 'call Dana before merging'));
  runHook('write', dir, { hook_event_name: 'PreCompact' }, { ORK_HANDOFF_NOW: '2000' });
  assert.equal(hook.parseHandoff(readFileSync(file, 'utf8')).note, 'call Dana before merging');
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

function readdirSafe(p) {
  try { return execFileSync('ls', ['-A', p], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return []; }
}
mkdirSync(tmpdir(), { recursive: true });

console.log(`\n${pass} ok, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
