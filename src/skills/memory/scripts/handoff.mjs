#!/usr/bin/env node
/**
 * /ork:memory resume and /ork:memory handoff <note>.
 *
 *   node handoff.mjs resume [dir]   read the handoff file, re-check every claim, print LIVE / STALE / GONE
 *   node handoff.mjs note <text>    add a human note to the handoff file (kept across automatic rewrites)
 *
 * The file is <git-dir>/ork-handoff.md, written by hooks/bin/handoff.mjs (SessionEnd,
 * PreCompact, Stop). This script trusts nothing in it: each claim is checked against live
 * state (git, gh, the file system) and marked.
 *
 *   LIVE  the claim still holds
 *   STALE it held when written and has moved on, or it could not be checked
 *   GONE  what it names no longer exists
 *
 * Node 16 syntax only. Read-only except `note`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOOK = '../../../hooks/bin/handoff.mjs';

function run(cmd, args, cwd, timeout = 4000) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.error || r.status !== 0 ? null : r.stdout;
}

/** The live-state probes. Tests replace them. */
export function liveEnv(cwd, env = process.env) {
  return {
    git: (args) => run('git', ['--no-optional-locks', ...args], cwd),
    gh: (args) => run('gh', args, cwd, 8000),
    exists: (p) => existsSync(p),
    tasks: (session) => {
      const dir = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'tasks', session);
      if (!/^[\w-]{8,64}$/.test(session || '') || !existsSync(dir)) return null;
      return dir;
    },
    readJson: (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } },
    listDir: (p) => { try { return readdirSync(p); } catch { return []; } },
  };
}

const L = (mark, text) => ({ mark, text });

/** Re-check every claim in a parsed handoff against live state. Returns [{ mark, text }]. */
export function checkClaims(h, live) {
  const out = [];
  const branch = h.keys.branch || '';
  const sha = h.keys.head || '';

  // branch exists, and is it still the current branch
  if (branch && branch !== 'HEAD') {
    const has = live.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    out.push(has ? L('LIVE', `branch ${branch} exists`) : L('GONE', `branch ${branch} no longer exists`));
  }

  // head sha
  if (sha && sha !== '(initial)') {
    const tip = branch && branch !== 'HEAD' ? live.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) : live.git(['rev-parse', 'HEAD']);
    const known = live.git(['cat-file', '-e', `${sha}^{commit}`]) !== null;
    if (!known) out.push(L('GONE', `head ${sha.slice(0, 10)} is not in this repository`));
    else if (tip && tip.trim() === sha) out.push(L('LIVE', `head ${sha.slice(0, 10)} is still the tip of ${branch || 'HEAD'}`));
    else out.push(L('STALE', `head ${sha.slice(0, 10)} exists but ${branch || 'HEAD'} is now at ${(tip || '?').trim().slice(0, 10)}`));
  }

  // commits: present, and still part of this history
  for (const c of h.commits) {
    const id = c.split(' ')[0];
    const known = live.git(['cat-file', '-e', `${id}^{commit}`]) !== null;
    if (!known) { out.push(L('GONE', `commit ${c}`)); continue; }
    const anc = live.git(['merge-base', '--is-ancestor', id, 'HEAD']);
    out.push(anc !== null ? L('LIVE', `commit ${c}`) : L('STALE', `commit ${c} (not in the current branch history)`));
  }

  // dirty files: does the file still exist
  for (const p of h.dirty) {
    out.push(live.exists(p) ? L('LIVE', `file ${p}`) : L('GONE', `file ${p}`));
  }

  // open PR for the branch (the hook never calls gh; resume does)
  if (branch && branch !== 'HEAD') {
    const raw = live.gh(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,headRefOid', '--limit', '1']);
    if (raw === null) out.push(L('STALE', `open PR for ${branch}: not checked (gh missing, offline or not signed in)`));
    else {
      let prs = [];
      try { prs = JSON.parse(raw); } catch { /* treated as none */ }
      if (prs.length === 0) out.push(L('GONE', `no open PR for ${branch}`));
      else if (prs[0].headRefOid === sha) out.push(L('LIVE', `PR #${prs[0].number} is open at the recorded head`));
      else out.push(L('STALE', `PR #${prs[0].number} is open but its head is ${String(prs[0].headRefOid).slice(0, 10)}`));
    }
  }

  // transcript
  if (h.keys.transcript) {
    out.push(live.exists(h.keys.transcript) ? L('LIVE', `transcript ${h.keys.transcript}`) : L('GONE', `transcript ${h.keys.transcript}`));
  }

  // tasks: against the task list Claude Code persisted for that session
  if (h.tasks.length) {
    const dir = h.keys.session ? live.tasks(h.keys.session) : null;
    const now = new Map();
    if (dir) {
      for (const f of live.listDir(dir).filter((n) => n.endsWith('.json'))) {
        const t = live.readJson(join(dir, f));
        if (t && typeof t.subject === 'string') now.set(t.subject.replace(/\s+/g, ' ').slice(0, 120), String(t.status || 'pending'));
      }
    }
    for (const t of h.tasks) {
      if (!dir || !now.has(t.subject)) out.push(L('GONE', `task [${t.status}] ${t.subject}`));
      else out.push(now.get(t.subject) === t.status ? L('LIVE', `task [${t.status}] ${t.subject}`) : L('STALE', `task ${t.subject} is now ${now.get(t.subject)}`));
    }
  }
  return out;
}

export function report(h, claims, branchNow, now = Date.now()) {
  const mins = Math.max(Math.floor((now - h.ts) / 60000), 0);
  const age = mins < 60 ? `${mins} min` : mins < 2880 ? `${Math.floor(mins / 60)} h` : `${Math.floor(mins / 1440)} days`;
  const lines = [
    `Handoff written ${age} ago (${h.keys.event || 'unknown event'}) on ${h.keys.branch || '?'}; current branch ${branchNow || '?'}${branchNow && h.keys.branch && branchNow !== h.keys.branch ? ' (differs)' : ''}`,
  ];
  if (h.keys.resume) lines.push(`To continue the conversation itself: ${h.keys.resume}`);
  for (const c of claims) lines.push(`${c.mark.padEnd(5)} ${c.text}`);
  if (h.note) lines.push('', 'Note:', h.note);
  const n = (m) => claims.filter((c) => c.mark === m).length;
  lines.push('', `${n('LIVE')} LIVE, ${n('STALE')} STALE, ${n('GONE')} GONE. Trust only the LIVE lines.`);
  return lines.join('\n');
}

/** Replace the `## note` section of a handoff file, keeping everything else byte for byte. */
export function setNote(text, note) {
  const i = text.indexOf('\n## note\n');
  const head = i === -1 ? text.replace(/\n*$/, '') + '\n' : text.slice(0, i + 1);
  return `${head}\n## note\n${note}\n`.replace(/\n\n\n/g, '\n\n');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const hook = await import(new URL(HOOK, import.meta.url).href).catch(() => null);
  if (!hook) { console.log('The handoff hook script is missing from this install; nothing to read.'); return; }
  const cwd = process.cwd();
  const gitDir = (run('git', ['rev-parse', '--absolute-git-dir'], cwd) || '').trim();
  if (!gitDir) { console.log('Not inside a git repository, so there is no handoff file.'); return; }
  const file = join(gitDir, hook.FILE_NAME);

  if (cmd === 'resume') {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { console.log(`No handoff file at ${file}. Nothing was written for this branch yet.`); return; }
    const h = hook.parseHandoff(text);
    const live = liveEnv(cwd);
    const branchNow = (live.git(['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim();
    console.log(report(h, checkClaims(h, live), branchNow));
  } else if (cmd === 'note') {
    const note = rest.join(' ').trim();
    if (!note) { console.log('Usage: handoff.mjs note <text>'); return; }
    const start = Date.now();
    let existing = null;
    try { existing = readFileSync(file, 'utf8'); } catch { /* none yet */ }
    let text = existing ? setNote(existing, note) : null;
    if (text === null) {
      const g = hook.gather(cwd, start, 2000);
      if (!g) { console.log('Could not read git state; note not saved.'); return; }
      g.snap.tasks = [];
      text = hook.render(g.snap, { ts: start, event: 'note', note });
    }
    const res = hook.writeHandoff(gitDir, () => text, start);
    console.log(res === 'written' ? `Note saved in ${file}` : `Note not saved (${res}).`);
  } else {
    console.log('Usage: handoff.mjs resume | note <text>');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
