import { spawnSync } from 'node:child_process';
import {
  closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const FILE_NAME = 'ork-handoff.md';
export const BUDGET_MS = 200;
const MAX_DIRTY = 50;
const LOCK_WAIT_MS = 60;
const LOCK_STALE_MS = 2000;

function git(args, cwd, timeout) {
  const r = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd, encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return r.status === 0 && typeof r.stdout === 'string' ? r.stdout : null;
}

/** Branch, head sha and dirty file names from one `git status` call. */
export function parseStatusV2(out) {
  const snap = { branch: '', sha: '', dirty: [] };
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith('# branch.oid ')) snap.sha = t.slice(13);
    else if (t.startsWith('# branch.head ')) snap.branch = t.slice(14);
    else if (t.startsWith('1 ')) snap.dirty.push(t.split(' ').slice(8).join(' '));
    else if (t.startsWith('2 ')) { snap.dirty.push(t.split(' ').slice(9).join(' ')); i++; }
    else if (t.startsWith('u ')) snap.dirty.push(t.split(' ').slice(10).join(' '));
    else if (t.startsWith('? ')) snap.dirty.push(t.slice(2));
  }
  if (snap.branch === '(detached)') snap.branch = 'HEAD';
  snap.dirty = snap.dirty.filter(Boolean).sort();
  return snap;
}

export function stateHash(snap) {
  return createHash('sha1').update(JSON.stringify([snap.branch, snap.sha, snap.dirty])).digest('hex').slice(0, 12);
}

export function render(snap, meta) {
  const L = [
    '# ork session handoff',
    `written_ms: ${meta.ts}`,
    `written: ${new Date(meta.ts).toISOString()}`,
    `event: ${meta.event}`,
    `hash: ${stateHash(snap)}`,
    `branch: ${snap.branch}`,
    `head: ${snap.sha}`,
  ];
  if (meta.session) L.push(`session: ${meta.session}`);
  if (meta.transcript) L.push(`transcript: ${meta.transcript}`);
  if (meta.session) L.push(`resume: claude --resume ${meta.session}`);
  L.push('', '## dirty', ...snap.dirty.slice(0, MAX_DIRTY).map((p) => `- ${p}`));
  if (snap.dirty.length > MAX_DIRTY) L.push(`- (+${snap.dirty.length - MAX_DIRTY} more)`);
  L.push('', '## commits', ...snap.commits.map((c) => `- ${c}`));
  L.push('', '## tasks', ...snap.tasks.map((t) => `- [${t.status}] ${t.subject}`));
  L.push('', '## note', meta.note || '');
  return L.join('\n') + '\n';
}

/** Parse a handoff file: header keys, and the list items of each `## ` section. */
export function parseHandoff(text) {
  const h = { keys: {}, dirty: [], commits: [], tasks: [], note: '' };
  let section = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) { section = line.slice(3).trim(); continue; }
    if (section === null) {
      const m = /^([a-z_]+): (.*)$/.exec(line);
      if (m) h.keys[m[1]] = m[2];
    } else if (section === 'note') {
      h.note += (h.note ? '\n' : '') + line;
    } else if (line.startsWith('- ') && (section === 'dirty' || section === 'commits')) {
      h[section].push(line.slice(2));
    } else if (line.startsWith('- ') && section === 'tasks') {
      const m = /^- \[([^\]]*)\] (.*)$/.exec(line);
      if (m) h.tasks.push({ status: m[1], subject: m[2] });
    }
  }
  h.note = h.note.replace(/\n+$/, '');
  h.ts = Number(h.keys.written_ms) || 0;
  return h;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Keep the latest snapshot across concurrent manual writes.
export function writeHandoff(gitDir, build, ts) {
  const file = join(gitDir, FILE_NAME);
  const lock = file + '.lock';
  const deadline = Date.now() + LOCK_WAIT_MS;
  let fd = null;
  for (;;) {
    try { fd = openSync(lock, 'wx'); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) { unlinkSync(lock); continue; } } catch { /* raced */ }
      if (Date.now() >= deadline) return 'skipped-locked';
      sleepMs(3);
    }
  }
  try {
    let existing = null;
    try { existing = parseHandoff(readFileSync(file, 'utf8')); } catch { /* no file yet */ }
    if (existing && existing.ts > ts) return 'skipped-older';
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, build(existing ? existing.note : ''));
    renameSync(tmp, file);
    return 'written';
  } finally {
    try { closeSync(fd); } catch { /* closed */ }
    try { unlinkSync(lock); } catch { /* gone */ }
  }
}

export function gather(cwd, start, budget = BUDGET_MS) {
  const left = () => budget - (Date.now() - start);
  const gitDir = (git(['rev-parse', '--absolute-git-dir'], cwd, Math.max(left(), 1)) || '').trim();
  if (!gitDir) return null;
  const st = git(['status', '--porcelain=v2', '--branch', '-z'], cwd, Math.max(left(), 1));
  if (st === null) return null;
  const snap = parseStatusV2(st);
  snap.commits = [];
  if (left() > 20 && snap.sha && snap.sha !== '(initial)') {
    const log = git(['log', '-5', '--format=%h %s'], cwd, Math.max(left(), 1));
    if (log) snap.commits = log.split('\n').filter(Boolean).map((c) => c.slice(0, 120));
  }
  return { gitDir, snap, over: left() < 0 };
}
