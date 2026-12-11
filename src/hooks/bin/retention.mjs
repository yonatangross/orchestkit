/**
 * Deletes the files this plugin keeps for a limited time. Run by bin/run-hook.mjs after a hook, at most once an hour,
 * so a file past its period is deleted at the next due sweep; with no hook run, nothing is deleted.
 *
 * Plain ESM, like analytics-rotate.mjs: the runner imports it without the compiled bundles. Every failure is swallowed;
 * a sweep must never break a hook.
 */
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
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

/**
 * Run `fn` with the working directory bound to `dir`, so every relative name in it refers to that directory even if its
 * path is swapped meanwhile. `dir` must be a physical path (no link on the way): the directory entered is checked
 * against it. Returns undefined, without calling `fn`, when it is anything else.
 */
export function within(dir, fn) {
  let before;
  try {
    before = lstatSync(dir);
  } catch {
    return undefined;
  }
  if (!before.isDirectory() || (typeof process.getuid === 'function' && before.uid !== process.getuid())) return undefined;
  let back;
  try {
    back = process.cwd();
    process.chdir(dir);
  } catch {
    return undefined;
  }
  try {
    const here = statSync('.');
    if (process.cwd() !== dir || here.ino !== before.ino || here.dev !== before.dev) return undefined;
    return fn();
  } finally {
    try {
      process.chdir(back);
    } catch {
      process.chdir(homedir());
    }
  }
}

/**
 * `root` resolved, then each of `parts` below it, creating what is missing one level at a time from inside the verified
 * parent, so nothing is ever created through a link. Returns null when a part is anything but a directory of this user.
 */
export function ensureDirs(root, ...parts) {
  let dir;
  try {
    dir = realpathSync(root);
  } catch {
    return null;
  }
  for (const part of parts) {
    const there = within(dir, () => {
      try {
        mkdirSync(part, { mode: 0o700 });
      } catch {
        // Exists, or cannot be made: the check below decides.
      }
      return ownDir(part);
    });
    if (!there) return null;
    dir = join(dir, part);
  }
  return dir;
}

/**
 * Delete `name` (in the bound working directory) if it is still older than `maxAgeMs` once it has been moved aside: a
 * hook that just refreshed the stash keeps it. The move is atomic, so one process judges one file.
 */
function expireStash(name, maxAgeMs, now) {
  try {
    const st = lstatSync(name);
    if (!st.isFile() || now - st.mtimeMs <= maxAgeMs) return false;
    const aside = `${name.split('.')[0]}.txt.tmp.${randomBytes(8).toString('hex')}`;
    renameSync(name, aside);
    if (now - lstatSync(aside).mtimeMs <= maxAgeMs) {
      try {
        linkSync(aside, name);
      } catch {
        // A new stash took the name meanwhile.
      }
      unlinkSync(aside);
      return false;
    }
    unlinkSync(aside);
    return true;
  } catch {
    // Gone or not ours: leave it.
    return false;
  }
}

/** Delete the stash files directly in `dir` older than `maxAgeMs`. Returns how many went. */
export function expireFiles(dir, maxAgeMs, now = Date.now()) {
  return (
    within(dir, () => {
      let removed = 0;
      for (const name of list('.')) {
        if (STASH_NAME.test(name) && expireStash(name, maxAgeMs, now)) removed++;
      }
      return removed;
    }) ?? 0
  );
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
      // The emptied directory is left: removing it by path would step outside the verified one.
      if (stash) expireFiles(stash, SECRET_STASH_MAX_AGE_MS, now);
    }
  }
}

/** Drop the claim only if it is still ours: moved aside first, so the check and the removal are about one file. */
function releaseClaim(lock, token) {
  try {
    const mine = `${lock}.${token}.release`;
    renameSync(lock, mine);
    if (readFileSync(mine, 'utf8') !== token) linkSync(mine, lock);
    unlinkSync(mine);
  } catch {
    // Gone already, or another process's claim stands.
  }
}

/** A claim left by a killed process is moved aside, which only one process can do, and dropped if it is still old. */
function dropStaleClaim(lock, token, now) {
  try {
    if (now - lstatSync(lock).mtimeMs <= CLAIM_MAX_AGE_MS) return;
    const grabbed = `${lock}.${token}`;
    renameSync(lock, grabbed);
    // A fresh claim may have replaced the stale one in between: put that one back.
    if (now - lstatSync(grabbed).mtimeMs <= CLAIM_MAX_AGE_MS) linkSync(grabbed, lock);
    unlinkSync(grabbed);
  } catch {
    // Gone already, or taken by another process.
  }
}

/**
 * Take the right to sweep: one process at a time (an exclusive create holding this process's token, so only its owner
 * removes it), at most once per interval. The stamp is removed and created anew, never opened, so a link planted at its
 * path is replaced and its target left alone.
 */
function claim(dir, now) {
  return (
    within(dir, () => {
      const stamp = 'retention.stamp';
      const lock = `${stamp}.lock`;
      const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
      try {
        writeFileSync(lock, token, { flag: 'wx' });
      } catch {
        dropStaleClaim(lock, token, now);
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
        // A file written this millisecond can read as just ahead of the clock.
        if (st && st.isFile() && age >= -1000 && age < SWEEP_EVERY_MS) return false;
        try {
          if (st?.isDirectory()) rmdirSync(stamp);
          else if (st) unlinkSync(stamp);
          writeFileSync(stamp, '', { flag: 'wx' });
        } catch {
          // Something that cannot be replaced sits at the path: sweep anyway rather than never again.
        }
        return true;
      } finally {
        releaseClaim(lock, token);
      }
    }) ?? false
  );
}

/** Run a sweep unless one ran in the last hour. Returns true when it swept. Never throws. */
export function sweepIfDue({ home, tmpDirs, now = Date.now() } = {}) {
  try {
    const owner = home ?? homedir();
    const dir = ensureDirs(owner, '.claude', 'state', 'orchestkit');
    if (!dir || !claim(dir, now)) return false;
    sweep({ home: owner, tmpDirs, now });
    return true;
  } catch {
    return false;
  }
}
