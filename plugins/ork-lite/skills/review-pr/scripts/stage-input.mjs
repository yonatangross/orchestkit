// stage-input.mjs: where the gated main thread stages the diff for the reviewers (#4677).
//
// The reviewers the skill spawns have no shell (Read, Grep and Glob only), so they cannot
// run gh-read.mjs or git-read.mjs. The main thread stages what they read as files and passes
// the printed paths to the workflows: the diff with `gh-read.mjs pr diff <n> --stage` or
// `git-read.mjs diff <range> --stage` (diffFile), and the CI evidence with
// `gh-read.mjs pr checks <n> --stage` (checks.txt) and `gh-read.mjs run view <id> --log-failed
// --stage` (ci-log-<uuid>.txt), both passed as evidence.
//
// Where the files go: under CLAUDE_JOB_DIR when it is set, the per-session job dir Claude Code
// documents for background sessions. It must then be an absolute path to an existing
// directory, or nothing is staged and the read does not run. When it is unset or empty (an
// ordinary foreground session) every stage call gets its own fresh directory under the temp
// dir, created by mkdtemp (0700, never a name another process chose). The dir under a job dir
// is 0700, a file 0600, and a symlink at the target is refused, never followed. A fallback dir
// is not removed afterwards: the paths stay readable for the length of the review.

import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export class StageRefused extends Error {}

/** The staging dir, created if needed, or a StageRefused with the reason. */
export function stageDir(env = process.env) {
  const job = env.CLAUDE_JOB_DIR ?? '';
  // Unset or empty: a foreground session. A fresh private dir, one per call.
  if (job === '') {
    const base = path.resolve(env.TMPDIR || tmpdir());
    return mkdtempSync(path.join(base, 'ork-review-input-'));
  }
  if (!path.isAbsolute(job)) throw new StageRefused(`CLAUDE_JOB_DIR (${job}) is not an absolute path, so there is nowhere to stage the files`);
  try {
    if (!statSync(job).isDirectory()) throw new StageRefused(`CLAUDE_JOB_DIR (${job}) is not a directory`);
  } catch (err) {
    if (err instanceof StageRefused) throw err;
    throw new StageRefused(`CLAUDE_JOB_DIR (${job}) does not exist`);
  }
  const dir = path.join(job, 'review-input');
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new StageRefused(`${dir} exists and is not a plain directory`);
  } catch (err) {
    if (err instanceof StageRefused) throw err;
    mkdirSync(dir, { mode: 0o700 });
  }
  chmodSync(dir, 0o700);
  return dir;
}

/** Write text to <dir>/<name> (0600, never through a symlink) and return the path. dir is what stageDir returned. */
export function stageFile(name, text, dir) {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) throw new StageRefused(`bad staged file name ${name}`);
  // Several failed jobs can share one review directory, even for the same run.
  const log = name === 'ci-log.txt';
  const file = path.join(dir, log ? `ci-log-${randomUUID()}.txt` : name);
  const mode = log ? constants.O_EXCL : constants.O_TRUNC;
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | mode | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  chmodSync(file, 0o600);
  return file;
}
