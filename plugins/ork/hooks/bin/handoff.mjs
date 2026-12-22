#!/usr/bin/env node
/**
 * Automatic session handoff (operator pick 2026-12-09).
 *
 * One standalone script, no dependencies, no model call, no network. It is not
 * a dist bundle handler: dist is release-owned and this file runs as it is.
 * Node 16 syntax only (the hook floor).
 *
 *   handoff.mjs write   SessionEnd, PreCompact, Stop: write the handoff file
 *   handoff.mjs inject  SessionStart: print ONE line when a fresh handoff exists
 *
 * File: <git-dir>/ork-handoff.md. It lives in the git dir, so it never shows in
 * git status, is never committed, and each linked worktree has its own. Outside
 * a git repo nothing is written.
 *
 * What it records: branch, head sha, dirty file NAMES, the last 5 commit
 * subjects, the session's open task titles when Claude Code persisted a task
 * list, session id and transcript path. Never an env value, never file content.
 *
 * Writes are atomic (temp file + rename) under a short lock, and each carries a
 * timestamp taken when the hook started. A write whose timestamp is older than
 * the file's is skipped, so a late PreCompact never overwrites a newer
 * SessionEnd. Stop writes only when branch, sha or the dirty list changed.
 *
 * Budget: a write that has not finished its reads inside ~200 ms is skipped.
 * The script always exits 0 and never blocks a session.
 *
 * Opt out: ORK_HANDOFF=0 (also off, false, no).
 */

import { spawnSync } from 'node:child_process';
import {
  closeSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const FILE_NAME = 'ork-handoff.md';
export const BUDGET_MS = 200;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_DIRTY = 50;
const MAX_TASKS = 10;
const LOCK_WAIT_MS = 60;
const LOCK_STALE_MS = 2000;

export function optedOut(env = process.env) {
  return ['0', 'off', 'false', 'no'].includes(String(env.ORK_HANDOFF || '').toLowerCase());
}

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

/** Open task titles from the task list Claude Code persists for this session, if any. */
export function readTasks(sessionId, env = process.env) {
  if (!/^[\w-]{8,64}$/.test(sessionId || '')) return [];
  const base = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const dir = join(base, 'tasks', sessionId);
  const out = [];
  try {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
      if (out.length >= MAX_TASKS) break;
      try {
        const t = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        if (t && typeof t.subject === 'string' && t.status !== 'completed' && t.status !== 'deleted') {
          out.push({ status: String(t.status || 'pending'), subject: t.subject.replace(/\s+/g, ' ').slice(0, 120) });
        }
      } catch { /* one bad task file is not a reason to skip the rest */ }
    }
  } catch { /* no task list persisted */ }
  return out;
}

export function render(snap, meta) {
  const L = [
    '# ork session handoff (automatic, written by a hook, no model call)',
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

/**
 * Atomic, ordered write. Returns 'written', 'skipped-older', 'skipped-unchanged',
 * or 'skipped-locked'. `onlyIfChanged` is the Stop rule: write only when the
 * state hash differs from the file's.
 */
export function writeHandoff(gitDir, build, ts, { onlyIfChanged = false, hash = '' } = {}) {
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
    if (onlyIfChanged && existing && existing.keys.hash === hash) return 'skipped-unchanged';
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, build(existing ? existing.note : ''));
    renameSync(tmp, file);
    return 'written';
  } finally {
    try { closeSync(fd); } catch { /* closed */ }
    try { unlinkSync(lock); } catch { /* gone */ }
  }
}

function readStdin() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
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

export function runWrite(input, env = process.env) {
  const start = Date.now();
  const ts = Number(env.ORK_HANDOFF_NOW) || start;
  const event = input.hook_event_name || env.ORK_HANDOFF_EVENT || 'SessionEnd';
  const g = gather(input.cwd || process.cwd(), start);
  if (!g || g.over) return 'skipped-budget';
  g.snap.tasks = readTasks(input.session_id, env);
  const meta = { ts, event: input.trigger ? `${event} (${input.trigger})` : event, session: input.session_id, transcript: input.transcript_path };
  return writeHandoff(g.gitDir, (note) => render(g.snap, { ...meta, note }), ts, {
    onlyIfChanged: event === 'Stop',
    hash: stateHash(g.snap),
  });
}

export function ageText(ms) {
  const m = Math.floor(ms / 60000);
  return m < 60 ? `${Math.max(m, 0)} min` : `${Math.floor(m / 60)} h`;
}

/** The SessionStart line, or '' when there is nothing fresh for this branch. */
export function injectLine(cwd, env = process.env, now = Date.now()) {
  const out = git(['rev-parse', '--absolute-git-dir', '--abbrev-ref', 'HEAD'], cwd, 150);
  if (!out) return '';
  const [gitDir, branch] = out.trim().split('\n');
  let h;
  try { h = parseHandoff(readFileSync(join(gitDir, FILE_NAME), 'utf8')); } catch { return ''; }
  const age = now - h.ts;
  if (!h.ts || age < 0 || age > MAX_AGE_MS || h.keys.branch !== branch) return '';
  return `Handoff from ${ageText(age)} ago on ${branch}: run /ork:memory resume`;
}

export const GUARDS_NOTICE = 'OrchestKit 13.0.0 is coming and removes the built-in command guards. They move to a separate plugin, ork-guards. Install it right after you update to 13.0.0 to keep them.';

/**
 * Shows the person (systemMessage, never the model) the 13.0.0 notice once per installed plugin.
 * An empty file in the plugin's data folder remembers it; if it cannot be written, the notice
 * shows again next time. Claude Code marks a session nobody watches with SESSION_ATTENDED=0
 * (`claude -p` and hosts built on the SDK): it stays silent there and keeps the notice for later.
 */
export function guardsNotice(env = process.env) {
  if (env.CLAUDE_CODE_SESSION_ATTENDED === '0' || String(env.CLAUDE_CODE_ENTRYPOINT || '').startsWith('sdk-')) return {};
  const show = { systemMessage: GUARDS_NOTICE };
  let dir;
  try {
    dir = env.CLAUDE_PLUGIN_DATA || join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins', 'data', 'ork-orchestkit');
    mkdirSync(dir, { recursive: true });
  } catch { return show; } // EEXIST here means a file in place of the folder, not a shown notice
  try { writeFileSync(join(dir, 'guards-notice-13'), '', { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') return {};
  }
  return show;
}

function main() {
  const mode = process.argv[2];
  try {
    const notice = mode === 'inject' ? guardsNotice() : {};
    if (optedOut()) {
      if (notice.systemMessage) process.stdout.write(JSON.stringify(notice));
      return;
    }
    if (mode === 'write') {
      runWrite(readStdin());
    } else if (mode === 'inject') {
      const line = injectLine(process.cwd());
      if (line || notice.systemMessage) {
        process.stdout.write(JSON.stringify(!line ? notice : { ...notice, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: line } }));
      }
    }
  } catch { /* a handoff must never break a session */ }
}

/** Node resolves links in import.meta.url but not in argv[1], which is a linked path when ~/.claude is a link. */
function isMain(path) {
  if (!path) return false;
  const same = (p) => import.meta.url === pathToFileURL(p).href;
  if (same(path)) return true;
  try { return same(realpathSync(path)); } catch { return false; }
}

if (isMain(process.argv[1])) main();
