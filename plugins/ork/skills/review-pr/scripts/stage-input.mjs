// stage-input.mjs: where the gated main thread stages the diff for the reviewers (#4677).
//
// The reviewers the skill spawns have no shell (Read, Grep and Glob only), so they cannot
// run gh-read.mjs or git-read.mjs. The main thread stages the diff as a file with
// `gh-read.mjs pr diff <n> --stage` or `git-read.mjs diff <range> --stage` and passes the
// printed path to the workflows as diffFile. The file lives under CLAUDE_JOB_DIR, the
// per-session job dir Claude Code sets: it must be an absolute path to an existing
// directory, or nothing is staged and the read does not run. The dir under it is 0700,
// the file 0600, and a symlink at the target is refused, never followed.

import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';

export class StageRefused extends Error {}

/** The staging dir, created if needed, or a StageRefused with the reason. */
export function stageDir(env = process.env) {
  const job = env.CLAUDE_JOB_DIR ?? '';
  if (!job || !path.isAbsolute(job)) throw new StageRefused('CLAUDE_JOB_DIR is unset or not an absolute path, so there is nowhere to stage the diff');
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

/** Write text to <stage dir>/<name> (0600, never through a symlink) and return the path. */
export function stageFile(name, text, env = process.env) {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) throw new StageRefused(`bad staged file name ${name}`);
  const dir = stageDir(env);
  const file = path.join(dir, name);
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  chmodSync(file, 0o600);
  return file;
}
