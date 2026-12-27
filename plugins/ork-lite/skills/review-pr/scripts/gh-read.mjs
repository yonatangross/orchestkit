#!/usr/bin/env node
// gh-read.mjs: the one way /ork:review-pr runs gh (#4677).
//
//   node gh-read.mjs <noun> <verb> [args] [flags]
//
// A review run starts with NO gh write credential. gh runs here with an
// environment built from nothing plus:
//   - GH_CONFIG_DIR and HOME pointing at a fresh empty directory, so gh finds
//     no logged-in user and falls back to nothing: unsetting GH_TOKEN alone is
//     not enough, gh would read the keyring entry the config names;
//   - GH_TOKEN or GH_ENTERPRISE_TOKEN set only from ORK_REVIEW_READ_TOKEN, a token the user made for
//     reading (Pull requests: read, Contents: read, Actions: read). Without it
//     the wrapper refuses before gh starts, and says what to do instead.
// GH_TOKEN, GITHUB_TOKEN, GH_ENTERPRISE_TOKEN and every other caller variable
// do not reach gh. The ambient login is used by exactly one script, and only
// with --post: post-review.mjs.
//
// Reads on the list (every other verb is refused, gh never runs):
//   pr view|diff|checks|list, run view|list, issue view|list, repo view.
// Every word is plain (letters, digits, - _ . / : ,), so no word is a quoted
// string, a path to write, a jq program or a template; a flag not on the verb's
// list is refused. gh api is not on the list.
// Exit status is gh's own. A refusal exits 2 with one line on stderr.
// Design: references/gh-read-wrapper.md.

import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StageRefused, stageDir, stageFile } from './stage-input.mjs';

export const PLAIN_WORD = /^[A-Za-z0-9_\-./:,]+$/;
const NUM = 'num';
const TEXT = 'text';
const spec = (none, arg = {}, positional = 1, min = positional) => ({ none, arg, positional, min });

/** The file --stage writes, by read: the diff, the CI check table, the failed-run log. */
export const STAGE_NAMES = { 'pr diff': 'diff.patch', 'pr checks': 'checks.txt', 'run view': 'ci-log.txt' };

/** The reads, keyed `noun verb`. `none` flags take no value, `arg` flags take the next word. */
export const VERBS = {
  'pr view': spec(['comments'], { json: TEXT }, 1, 0), // no target = the current branch's PR
  'pr diff': spec(['name-only', 'patch', 'stage'], {}), // --stage writes the diff to the job dir for the read-only reviewers
  'pr checks': spec(['required', 'stage'], { json: TEXT }),
  'pr list': spec([], { state: TEXT, limit: NUM, json: TEXT, base: TEXT, head: TEXT, author: TEXT }, 0),
  'run view': spec(['log-failed', 'log', 'stage'], { json: TEXT, job: NUM }),
  'run list': spec([], { limit: NUM, json: TEXT, branch: TEXT, workflow: TEXT, status: TEXT }, 0),
  'issue view': spec(['comments'], { json: TEXT }),
  'issue list': spec([], { state: TEXT, limit: NUM, json: TEXT, label: TEXT }, 0),
  'repo view': spec([], { json: TEXT }, 0),
};

/**
 * The first executable gh on an ABSOLUTE PATH entry, or null. An empty or
 * relative entry resolves against the cwd, the checkout under review, so it
 * never decides which gh runs (it would be code execution, not a credential leak).
 */
export function resolveGh(pathVar) {
  for (const dir of String(pathVar ?? '').split(':')) {
    if (!dir.startsWith('/')) continue;
    const file = path.join(dir, 'gh');
    try {
      if (statSync(file).isFile()) {
        accessSync(file, constants.X_OK);
        return file;
      }
    } catch {
      // not here, try the next entry
    }
  }
  return null;
}

class Refused extends Error {}
const refuse = (msg) => {
  throw new Refused(msg);
};

/** Return a reason the words are not a read on the list, or null. */
export function argsReason(argv) {
  const [noun, verb, ...rest] = argv;
  const key = `${noun} ${verb}`;
  if (!noun || !verb || !Object.keys(VERBS).includes(key)) return `${key.trim() || '(nothing)'} is not a read on the list`;
  if (argv.some((w) => !PLAIN_WORD.test(w))) return 'a word is not plain (letters, digits, - _ . / : , only)';
  const { none, arg, positional, min } = VERBS[key];
  let positionals = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i];
    if (!w.startsWith('-')) {
      positionals += 1;
      if (positionals > positional) return `${key} takes ${positional} target word(s), got more`;
      continue;
    }
    if (!w.startsWith('--') || w.includes('=')) return `flag ${w} is not allowed (use --flag value, long form only)`;
    const name = w.slice(2);
    if (none.includes(name)) continue;
    if (Object.keys(arg).includes(name)) {
      const val = rest[i + 1];
      if (val === undefined || val.startsWith('-')) return `flag ${w} needs a value`;
      if (arg[name] === NUM && !/^\d+$/.test(val)) return `flag ${w} needs a number`;
      i += 1;
      continue;
    }
    return `flag ${w} is not on the ${key} list`;
  }
  if (positionals < min) return `${key} needs a target (a number, a URL word or a branch)`;
  return null;
}

/** The environment gh gets: built from nothing. Exported so the test reads the same rule. */
export function readEnv(callerEnv, scratch) {
  const env = {
    PATH: callerEnv.PATH ?? '',
    HOME: scratch,
    GH_CONFIG_DIR: path.join(scratch, 'gh'),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PAGER: 'cat',
    PAGER: 'cat',
    NO_COLOR: '1',
  };
  const host = callerEnv.GH_HOST;
  if (host && /^[A-Za-z0-9.-]+$/.test(host)) env.GH_HOST = host;
  const readToken = callerEnv.ORK_REVIEW_READ_TOKEN;
  // Match the host classes in gh help environment. Never populate both.
  const target = env.GH_HOST?.toLowerCase() ?? 'github.com';
  const cloud = target === 'github.com' || target === 'github.localhost' || target.endsWith('.ghe.com');
  if (readToken) env[cloud ? 'GH_TOKEN' : 'GH_ENTERPRISE_TOKEN'] = readToken;
  return env;
}

function main(argv) {
  const why = argsReason(argv);
  if (why) {
    process.stderr.write(`gh-read: refused: ${why}\n`);
    return 2;
  }
  if (!process.env.ORK_REVIEW_READ_TOKEN) {
    process.stderr.write(
      'gh-read: refused: no read-only token. /ork:review-pr runs with no gh write credential. ' +
        'Set ORK_REVIEW_READ_TOKEN to a token made for reading (Pull requests: read, Contents: read, Actions: read), ' +
        'or review a range with git-read.mjs (`diff base...head`), which needs no gh login.\n',
    );
    return 2;
  }
  const gh = resolveGh(process.env.PATH);
  if (!gh) {
    process.stderr.write('gh-read: refused: gh was not found on an absolute PATH entry\n');
    return 2;
  }
  // --stage (pr diff, pr checks, run view): the output goes to a file and only its path is printed,
  // for reviewers that have no shell. The dir is made, or refused, before gh starts.
  const stage = argv.includes('--stage');
  const ghArgs = argv.filter((w) => w !== '--stage');
  const stageName = STAGE_NAMES[`${argv[0]} ${argv[1]}`];
  let stageTo = null;
  if (stage) {
    try {
      stageTo = stageDir();
    } catch (err) {
      if (err instanceof StageRefused) {
        process.stderr.write(`gh-read: refused: ${err.message}\n`);
        return 2;
      }
      throw err;
    }
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'ork-gh-read-'));
  try {
    mkdirSync(path.join(scratch, 'gh'));
    const r = spawnSync(gh, ghArgs, { env: readEnv(process.env, scratch), stdio: ['inherit', stage ? 'pipe' : 'inherit', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
    if (r.error) {
      process.stderr.write(`gh-read: refused: gh did not start (${r.error.message})\n`);
      return 2;
    }
    // gh pr checks exits 1 when a check failed and 8 when one is pending: that is the evidence the reviewers
    // need, so its table is staged with the exit code passed on. For the other verbs a non-zero exit is an
    // error, and an error is not staged.
    const evidence = r.status === 0 || (`${argv[0]} ${argv[1]}` === 'pr checks' && (r.status === 1 || r.status === 8));
    if (stage && evidence && r.stdout.length > 0) {
      try {
        process.stdout.write(`${stageFile(stageName, r.stdout.toString('utf8'), stageTo)}\n`);
      } catch (err) {
        process.stderr.write(`gh-read: refused: ${err instanceof StageRefused ? err.message : `could not stage the output (${err.code ?? err.message})`}\n`);
        return 2;
      }
    }
    return r.status ?? 2;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const self = fileURLToPath(import.meta.url);
let invoked = '';
try {
  invoked = process.argv[1] ? realpathSync(process.argv[1]) : '';
} catch {
  invoked = '';
}
if (invoked === realpathSync(self)) process.exit(main(process.argv.slice(2)));
