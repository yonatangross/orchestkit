/**
 * Deletes the files this plugin keeps for a limited time. Run by bin/run-hook.mjs after a hook, at most once an hour,
 * so a file past its period is deleted the next time any hook runs; with no hook run, nothing is deleted.
 *
 * Plain ESM, like analytics-rotate.mjs: the runner imports it without the compiled bundles. Every failure is swallowed;
 * a sweep must never break a hook.
 */
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const HOUR_MS = 60 * 60 * 1000;

/** Full tool results with credentials that older versions wrote under the session temp dir. Nothing writes them now. */
export const SECRET_STASH_MAX_AGE_MS = HOUR_MS;
/** The opt-in reversible stash (ORK_HEADROOM_REVERSIBLE=1): redacted results. Seven days: a long session still reads its pointers. */
export const HEADROOM_MAX_AGE_MS = 7 * 24 * HOUR_MS;
/** How often a sweep runs. */
export const SWEEP_EVERY_MS = HOUR_MS;

/** A real directory owned by this user. A symlink is not followed: it could point anywhere. */
function ownDir(path) {
  try {
    const st = lstatSync(path);
    return st.isDirectory() && (typeof process.getuid !== 'function' || st.uid === process.getuid());
  } catch {
    return false;
  }
}

function list(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** A stash this plugin wrote: a 12 hex content address, or the temporary file of one. Nothing else is ever deleted. */
const STASH_NAME = /^[0-9a-f]{12}\.txt(\.tmp\.[0-9a-f]+)?$/;

/** How long a claim on the sweep is honoured before it is taken to be left over from a killed process. */
const CLAIM_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * `root` resolved, then each of `parts` below it, only if every one is a real directory owned by this user. A symlink
 * anywhere below the root would move the sweep somewhere else, so the answer is then null.
 */
function anchored(root, ...parts) {
  let dir;
  try {
    dir = realpathSync(root);
  } catch {
    return null;
  }
  for (const part of parts) {
    dir = join(dir, part);
    if (!ownDir(dir)) return null;
  }
  return dir;
}

/** Delete the stash files directly in `dir` older than `maxAgeMs`. Returns how many went. */
export function expireFiles(dir, maxAgeMs, now = Date.now()) {
  if (!ownDir(dir)) return 0;
  let removed = 0;
  for (const name of list(dir)) {
    if (!STASH_NAME.test(name)) continue;
    const file = join(dir, name);
    try {
      const st = lstatSync(file);
      if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
        unlinkSync(file);
        removed++;
      }
    } catch {
      // Gone or not ours: leave it.
    }
  }
  return removed;
}

export function sweep({ home = homedir(), tmpDirs = [...new Set([tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp'])])], now = Date.now() } = {}) {
  const stashes = anchored(home, '.claude', 'state', 'orchestkit', 'headroom');
  if (stashes) expireFiles(stashes, HEADROOM_MAX_AGE_MS, now);
  for (const root of tmpDirs) {
    const tmp = anchored(root);
    if (!tmp) continue;
    for (const name of list(tmp)) {
      if (!name.startsWith('claude-session-')) continue;
      const stash = anchored(tmp, name, 'headroom');
      if (stash && expireFiles(stash, SECRET_STASH_MAX_AGE_MS, now) > 0) {
        try {
          rmdirSync(stash);
        } catch {
          // Not empty yet.
        }
      }
    }
  }
}

/** `<home>/.claude/state/orchestkit`, created if missing, or null when a symlink stands anywhere on the way. */
function stateDir(home) {
  let dir = realpathSync(home);
  for (const part of ['.claude', 'state', 'orchestkit']) {
    dir = join(dir, part);
    try {
      mkdirSync(dir);
    } catch {
      // Exists.
    }
    if (!ownDir(dir)) return null;
  }
  return dir;
}

/**
 * Take the right to sweep: one process at a time (an exclusive create), at most once per interval. The stamp is
 * removed and created anew, never opened, so a link planted at its path is replaced and its target left alone.
 */
function claim(dir, now) {
  const stamp = join(dir, 'retention.stamp');
  const lock = `${stamp}.lock`;
  try {
    writeFileSync(lock, '', { flag: 'wx' });
  } catch {
    try {
      if (now - lstatSync(lock).mtimeMs > CLAIM_MAX_AGE_MS) unlinkSync(lock);
    } catch {
      // Gone already.
    }
    return false;
  }
  try {
    let st;
    try {
      st = lstatSync(stamp);
    } catch {
      // No stamp yet.
    }
    // A stamp dated in the future (a clock change, a restored backup) must not stop sweeps until that date.
    const age = st ? now - st.mtimeMs : -1;
    if (st && !st.isSymbolicLink() && age >= 0 && age < SWEEP_EVERY_MS) return false;
    if (st) unlinkSync(stamp);
    writeFileSync(stamp, '', { flag: 'wx' });
    return true;
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // Gone already.
    }
  }
}

/** Run a sweep unless one ran in the last hour. Returns true when it swept. Never throws. */
export function sweepIfDue({ home, tmpDirs, now = Date.now() } = {}) {
  try {
    const owner = home ?? homedir();
    const dir = stateDir(owner);
    if (!dir || !claim(dir, now)) return false;
    sweep({ home: owner, tmpDirs, now });
    return true;
  } catch {
    return false;
  }
}
