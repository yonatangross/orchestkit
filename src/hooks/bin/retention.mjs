/**
 * Deletes the files this plugin keeps for a limited time. Run by bin/run-hook.mjs after a hook, at most once an hour,
 * so a file past its period is deleted the next time any hook runs; with no hook run, nothing is deleted.
 *
 * Plain ESM, like analytics-rotate.mjs: the runner imports it without the compiled bundles. Every failure is swallowed;
 * a sweep must never break a hook.
 */
import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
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

/** Delete the files directly in `dir` older than `maxAgeMs`. Returns how many went. */
export function expireFiles(dir, maxAgeMs, now = Date.now()) {
  if (!ownDir(dir)) return 0;
  let removed = 0;
  for (const name of list(dir)) {
    const file = join(dir, name);
    try {
      const st = lstatSync(file);
      if (!st.isDirectory() && now - st.mtimeMs > maxAgeMs) {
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
  expireFiles(join(home, '.claude', 'state', 'orchestkit', 'headroom'), HEADROOM_MAX_AGE_MS, now);
  for (const tmp of tmpDirs) {
    for (const name of list(tmp)) {
      if (!name.startsWith('claude-session-')) continue;
      const session = join(tmp, name);
      if (!ownDir(session)) continue;
      const stash = join(session, 'headroom');
      if (expireFiles(stash, SECRET_STASH_MAX_AGE_MS, now) > 0) {
        try {
          rmdirSync(stash);
        } catch {
          // Not empty yet.
        }
      }
    }
  }
}

/** Run a sweep unless one ran in the last hour. Returns true when it swept. */
export function sweepIfDue({ home = homedir(), tmpDirs, now = Date.now() } = {}) {
  try {
    const dir = join(home, '.claude', 'state', 'orchestkit');
    const stamp = join(dir, 'retention.stamp');
    try {
      if (now - lstatSync(stamp).mtimeMs < SWEEP_EVERY_MS) return false;
    } catch {
      // No stamp yet.
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(stamp, '');
    sweep({ home, tmpDirs, now });
    return true;
  } catch {
    return false;
  }
}
