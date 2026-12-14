#!/usr/bin/env node
// git-read.mjs: the one way /ork:review-pr runs git (#5015).
//
//   node git-read.mjs <verb> [flags] [revisions] [-- paths]
//
// Verbs: log, diff, show, status, rev-parse, blame, ls-files, merge-base,
// grep, cat-file. Each has a fixed flag list; every word is plain (letters,
// digits, - _ . / :), so no flag takes a value with = and no word names a
// program, a format string or a file to write.
//
// git runs with an environment built from nothing (no GIT_* variable, no
// PAGER, EDITOR, XDG or ssh variable from the caller survives) plus:
//   - global and system config off (GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL
//     and GIT_CONFIG_SYSTEM set to /dev/null), so no program named there runs;
//   - command-scope overrides for every program key a read can reach:
//     core.fsmonitor=false, core.hooksPath=/dev/null, hook.<event>.enabled=false
//     for every hook event, hook.<name>.enabled=false for every config hook,
//     core.pager=cat, log.showSignature=false, format.pretty=medium,
//     protocol.allow=never, diff.ignoreSubmodules=all,
//     status.submoduleSummary=false, submodule.recurse=false;
//   - --no-ext-diff and --no-textconv on every read that can print a diff
//     (diff, show, log), --no-textconv on blame and grep, and
//     --ignore-submodules=all on diff, show, log and status.
// A filter driver (filter.<name>.clean, smudge or process) left in the
// repo's own config is refused, not overridden: an empty value is not a
// documented "off" for a filter. With global config off, git-lfs filters do
// not run here, so an LFS file reads as its pointer.
//
// The work tree is never taken from config: the wrapper finds it from the
// directory alone (the nearest cwd ancestor holding .git) and passes
// --work-tree=<that dir> before the verb on every git call, so core.worktree
// (local, an include, or config.worktree under extensions.worktreeConfig) and
// core.bare cannot point a read at another directory such as HOME. A repo
// config that sets core.worktree or core.bare=true is refused as well.
//
// Refuses (exit 2, one line on stderr, git never runs the read): a verb or
// flag not on the list, a word that is not plain, an absolute path, a ..
// path, a :pathspec, a cwd outside a git work tree, git config that cannot be
// read, a filter driver in it, and core.worktree or core.bare=true in it.
// Otherwise exits with git's own status.
// Design and the full key list: references/git-read-wrapper.md.

import { spawnSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StageRefused, stageDir, stageFile } from './stage-input.mjs';

export const PLAIN_WORD = /^[A-Za-z0-9_\-./:]+$/;

const NUM = 'num';
const TEXT = 'text';
const spec = (shortNone, shortArg, longNone, longArg = {}, numeric = false) => ({ shortNone, shortArg, longNone, longArg, numeric });

/** The read verbs and their flags. A flag value is the next word (or glued to a short flag). */
export const VERBS = {
  log: spec('p', { n: NUM, U: NUM, S: TEXT, G: TEXT }, ['oneline', 'graph', 'stat', 'shortstat', 'numstat', 'name-only', 'name-status', 'no-merges', 'merges', 'first-parent', 'reverse', 'all', 'patch', 'follow', 'no-color', 'abbrev-commit', 'decorate', 'no-decorate', 'no-ext-diff', 'no-textconv'], { 'max-count': NUM, skip: NUM, since: TEXT, until: TEXT, after: TEXT, before: TEXT, author: TEXT, grep: TEXT, unified: NUM, 'diff-filter': TEXT }, true),
  diff: spec('pwbMR', { U: NUM }, ['stage', 'stat', 'shortstat', 'numstat', 'name-only', 'name-status', 'cached', 'staged', 'no-color', 'patch', 'merge-base', 'ignore-all-space', 'ignore-space-change', 'find-renames', 'check', 'minimal', 'no-renames', 'no-ext-diff', 'no-textconv'], { unified: NUM, 'diff-filter': TEXT }),
  show: spec('ps', { U: NUM }, ['stat', 'shortstat', 'numstat', 'name-only', 'name-status', 'oneline', 'no-patch', 'patch', 'no-color', 'abbrev-commit', 'no-ext-diff', 'no-textconv'], { unified: NUM }),
  status: spec('sb', {}, ['short', 'branch', 'porcelain', 'long', 'no-renames']),
  'rev-parse': spec('q', {}, ['abbrev-ref', 'short', 'verify', 'show-toplevel', 'git-dir', 'git-common-dir', 'is-inside-work-tree', 'quiet', 'symbolic-full-name', 'show-prefix']),
  blame: spec('wseMCl', { L: TEXT }, ['porcelain', 'line-porcelain', 'show-email', 'no-textconv']),
  'ls-files': spec('cmodzs', {}, ['cached', 'modified', 'others', 'deleted', 'exclude-standard', 'error-unmatch', 'full-name', 'stage']),
  'merge-base': spec('a', {}, ['is-ancestor', 'fork-point', 'all', 'octopus']),
  grep: spec('nilLcwvEFPhHIz', { e: TEXT, A: NUM, B: NUM, C: NUM, m: NUM }, ['cached', 'untracked', 'name-only', 'count', 'or', 'and', 'not', 'all-match', 'line-number', 'ignore-case', 'files-with-matches', 'word-regexp', 'invert-match', 'extended-regexp', 'fixed-strings', 'perl-regexp', 'no-textconv'], { 'max-depth': NUM, 'max-count': NUM, context: NUM }, true),
  'cat-file': spec('tspe', {}, []),
};

/** Flags the wrapper adds after the verb, whatever was typed. */
const FORCED = {
  log: ['--no-ext-diff', '--no-textconv', '--ignore-submodules=all'],
  diff: ['--no-ext-diff', '--no-textconv', '--ignore-submodules=all'],
  show: ['--no-ext-diff', '--no-textconv', '--ignore-submodules=all'],
  status: ['--ignore-submodules=all'],
  blame: ['--no-textconv'],
  grep: ['--no-textconv'],
};

// Every hook event git(1) documents in githooks(5); a read can fire
// post-index-change (measured on #5013), the rest are off for good measure.
export const HOOK_EVENTS = ['applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update', 'reference-transaction', 'push-to-checkout', 'pre-auto-gc', 'post-rewrite', 'sendemail-validate', 'fsmonitor-watchman', 'p4-changelist', 'p4-prepare-changelist', 'p4-post-changelist', 'p4-pre-submit', 'post-index-change'];

/** Command-scope overrides, as [key, value] pairs (passed in GIT_CONFIG_KEY_n, so any key spelling works). */
export const OVERRIDES = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['core.pager', 'cat'],
  ['log.showSignature', 'false'],
  ['format.pretty', 'medium'],
  ['protocol.allow', 'never'],
  ['diff.ignoreSubmodules', 'all'],
  ['status.submoduleSummary', 'false'],
  ['submodule.recurse', 'false'],
  ...HOOK_EVENTS.map((e) => [`hook.${e}.enabled`, 'false']),
];

const FILTER_KEY = /^filter\.(.+)\.(clean|smudge|process)$/;
const HOOK_COMMAND_KEY = /^hook\.(.+)\.command$/;

class Refused extends Error {}
const refuse = (why) => {
  throw new Refused(why);
};

/** Why a positional word (a revision or a path) is refused, or null. */
function wordReason(w) {
  if (w.startsWith('/')) return `an absolute path (${w})`;
  if (w.startsWith(':')) return `a pathspec or object search starting with : (${w})`;
  if (w.split(/[/:]/).includes('..')) return `a .. path (${w})`;
  return null;
}

/** Why these args are not a read on the list, or null. args[0] is the verb. */
export function argsReason(args) {
  const [verb, ...rest] = args;
  if (verb === undefined) return 'no git verb';
  if (!Object.hasOwn(VERBS, verb)) return `git ${verb} is not a read on the list (${Object.keys(VERBS).join(', ')})`;
  for (const a of args) if (!PLAIN_WORD.test(a)) return `a word that is not plain (letters, digits, - _ . / : only): ${JSON.stringify(a)}`;
  const s = VERBS[verb];
  const positionals = [];
  let given = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const t = rest[i];
    if (t === '--') {
      for (const p of rest.slice(i + 1)) {
        const why = wordReason(p);
        if (why) return why;
        positionals.push(p);
      }
      break;
    }
    if (!t.startsWith('-') || t === '-') {
      if (t === '-') return 'a - word (stdin)';
      const why = wordReason(t);
      if (why) return why;
      positionals.push(t);
      continue;
    }
    given += 1;
    if (t.startsWith('--')) {
      const name = t.slice(2);
      if (s.longNone.includes(name)) continue;
      const kind = s.longArg[name];
      if (!kind) return `git ${verb} ${t} is not on its flag list`;
      i += 1;
      const v = rest[i];
      if (v === undefined) return `git ${verb} ${t} has no value`;
      if (kind === NUM && !/^\d+$/.test(v)) return `git ${verb} ${t} takes a number`;
      if (v.startsWith('-')) return `git ${verb} ${t} value starts with - (${v})`;
      continue;
    }
    if (s.numeric && /^-\d+$/.test(t)) continue;
    for (let k = 1; k < t.length; k += 1) {
      const c = t[k];
      if (s.shortNone.includes(c)) continue;
      const kind = s.shortArg[c];
      if (!kind) return `git ${verb} -${c} is not on its flag list`;
      const glued = t.slice(k + 1);
      let v = glued;
      if (!glued) {
        i += 1;
        v = rest[i];
      }
      if (v === undefined) return `git ${verb} -${c} has no value`;
      if (kind === NUM && !/^\d+$/.test(v)) return `git ${verb} -${c} takes a number`;
      if (!glued && v.startsWith('-')) return `git ${verb} -${c} value starts with - (${v})`;
      break;
    }
  }
  if (verb === 'cat-file' && (given !== 1 || positionals.length !== 1)) return 'git cat-file takes one of -t -s -p -e and one object';
  return null;
}

/** The first absolute dir on PATH holding an executable git, or null. */
export function findGit(pathVar) {
  for (const dir of String(pathVar ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const g = path.join(dir, 'git');
    try {
      accessSync(g, constants.X_OK);
      return g;
    } catch {
      // not here
    }
  }
  return null;
}

/**
 * The environment git runs with: built from nothing, never copied from the
 * caller. HOME is kept (an absolute one) so a ~ in the repo's own include.path
 * resolves; global config is off whatever HOME holds.
 */
export function sanitizedEnv(gitBin, callerEnv, extra = []) {
  const env = {
    PATH: `${path.dirname(gitBin)}:/usr/bin:/bin`,
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
  };
  if (typeof callerEnv.HOME === 'string' && path.isAbsolute(callerEnv.HOME)) env.HOME = callerEnv.HOME;
  if (typeof callerEnv.TZ === 'string' && /^[A-Za-z0-9_+\-/:]+$/.test(callerEnv.TZ)) env.TZ = callerEnv.TZ;
  // Where git writes a temp file; a path, never a program.
  if (typeof callerEnv.TMPDIR === 'string' && path.isAbsolute(callerEnv.TMPDIR)) env.TMPDIR = callerEnv.TMPDIR;
  const pairs = [...OVERRIDES, ...extra];
  env.GIT_CONFIG_COUNT = String(pairs.length);
  pairs.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/**
 * The work tree root, found from the directory alone and never from git
 * config: the nearest ancestor of cwd (cwd included) holding a .git dir or
 * .git file, the first place git discovery looks. null when there is none.
 */
export function findTopLevel(cwd) {
  let dir;
  try {
    dir = realpathSync(cwd);
  } catch {
    return null;
  }
  for (;;) {
    let st = null;
    try {
      st = statSync(path.join(dir, '.git'));
    } catch {
      st = null;
    }
    if (st && (st.isDirectory() || st.isFile())) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function runGit(gitBin, env, cwd, args, capture, top) {
  // --work-tree goes before the verb, added here and never typed: the
  // caller's words start at the verb (argsReason), so none lands here.
  return spawnSync(gitBin, ['--no-pager', `--work-tree=${top}`, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * The checked setup for one read: the git binary, the work tree root (from
 * the directory, never from config), the sanitized environment with every
 * config hook turned off by name, after refusing a cwd outside a work tree,
 * unreadable config, or a filter driver, core.worktree or core.bare=true in
 * the repo's config.
 */
export function prepare(cwd, callerEnv = process.env) {
  const gitBin = findGit(callerEnv.PATH);
  if (!gitBin) refuse('no git on PATH');
  const base = sanitizedEnv(gitBin, callerEnv);
  const top = findTopLevel(cwd);
  if (!top) refuse(`the cwd is not inside a git work tree (${cwd})`);
  const inside = runGit(gitBin, base, cwd, ['rev-parse', '--is-inside-work-tree'], true, top);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') refuse(`the cwd is not inside a git work tree (${cwd})`);
  // One config read, which runs no program; -z keeps a key whose subsection
  // holds = or a newline whole. Global and system are already off here. The
  // listing holds config.worktree too when extensions.worktreeConfig is on.
  const listed = runGit(gitBin, base, cwd, ['config', '--list', '--includes', '-z'], true, top);
  if (listed.status !== 0) refuse(`the git config cannot be read (${(listed.stderr || '').trim().split('\n')[0] || `exit ${listed.status}`})`);
  const hookNames = new Set();
  let bareSet = false;
  for (const entry of listed.stdout.split('\0')) {
    if (!entry) continue;
    const nl = entry.indexOf('\n');
    const key = nl < 0 ? entry : entry.slice(0, nl);
    const value = nl < 0 ? '' : entry.slice(nl + 1);
    const lower = key.toLowerCase();
    const f = key.match(FILTER_KEY);
    if (f && value.trim() !== '') refuse(`the repo git config sets ${key}, a filter program a read would run; unset it or review elsewhere`);
    // --work-tree above outranks both keys; a repo that sets either is
    // refused too, so no read runs even if a git took them another way.
    if (lower === 'core.worktree') refuse(`the repo git config sets ${key}, which can point reads outside the repo; unset it or review elsewhere`);
    if (lower === 'core.bare') bareSet = true;
    const h = key.match(HOOK_COMMAND_KEY);
    if (h && lower.startsWith('hook.')) hookNames.add(h[1]);
  }
  // core.bare is judged by git's own bool parse, never a local word list:
  // git reads 2, -1, 0x1, 1k and 010 as true (git 2.55, measured on #5565),
  // and a key with no value as true. Every value is checked, not only the
  // last one git would use, and a value git cannot parse is refused too.
  if (bareSet) {
    const bare = runGit(gitBin, base, cwd, ['config', '--type=bool', '--get-all', 'core.bare'], true, top);
    if (bare.status !== 0) refuse('the repo git config sets core.bare to a value git cannot read as a boolean; fix it or review elsewhere');
    if (bare.stdout.split('\n').includes('true')) refuse('the repo git config sets core.bare=true, a bare repo has no work tree to review; review elsewhere');
  }
  const extra = [...hookNames].map((n) => [`hook.${n}.enabled`, 'false']);
  return { gitBin, top, env: sanitizedEnv(gitBin, callerEnv, extra) };
}

/** The full argv after the verb: the forced flags first, then the typed args. */
export function finalArgs(args) {
  const [verb, ...rest] = args;
  return [verb, ...(FORCED[verb] ?? []), ...rest];
}

/**
 * For the skill's own scripts (collect-rules.mjs): run one git read in the
 * sanitized environment and return stdout. The caller builds args itself, so
 * no word rule applies; the environment, overrides and forced flags do.
 * Throws on a refusal or a non-zero exit.
 */
export function gitReadSync(cwd, args, callerEnv = process.env) {
  const { gitBin, env, top } = prepare(cwd, callerEnv);
  const r = runGit(gitBin, env, cwd, finalArgs(args), true, top);
  if (r.status !== 0) {
    const err = new Error(`git ${args[0]} exited ${r.status}`);
    err.status = r.status;
    err.stderr = r.stderr;
    throw err;
  }
  return r.stdout;
}

function main(argv) {
  const why = argsReason(argv);
  if (why) {
    process.stderr.write(`git-read: refused: ${why}\n`);
    return 2;
  }
  let setup;
  try {
    setup = prepare(process.cwd());
  } catch (err) {
    if (err instanceof Refused) {
      process.stderr.write(`git-read: refused: ${err.message}\n`);
      return 2;
    }
    throw err;
  }
  // diff --stage (#4677): the diff goes under CLAUDE_JOB_DIR or into a fresh temp directory. Print only its path for the
  // reviewers that have no shell. The dir is checked before git runs.
  const stage = argv[0] === 'diff' && argv.includes('--stage');
  let stageTo = null;
  if (stage) {
    try {
      stageTo = stageDir();
    } catch (err) {
      if (err instanceof StageRefused) {
        process.stderr.write(`git-read: refused: ${err.message}\n`);
        return 2;
      }
      throw err;
    }
  }
  const gitArgs = stage ? finalArgs(argv.filter((w) => w !== '--stage')) : finalArgs(argv);
  const r = runGit(setup.gitBin, setup.env, process.cwd(), gitArgs, stage, setup.top);
  if (r.error) {
    process.stderr.write(`git-read: refused: git did not start (${r.error.message})\n`);
    return 2;
  }
  if (stage && r.status !== 0 && r.stderr) process.stderr.write(r.stderr);
  if (stage && r.status === 0) {
    try {
      process.stdout.write(`${stageFile('diff.patch', r.stdout, stageTo)}\n`);
    } catch (err) {
      process.stderr.write(`git-read: refused: ${err instanceof StageRefused ? err.message : `could not stage the diff (${err.code ?? err.message})`}\n`);
      return 2;
    }
  }
  return r.status ?? 2;
}

const self = fileURLToPath(import.meta.url);
let invoked = '';
try {
  invoked = process.argv[1] ? realpathSync(process.argv[1]) : '';
} catch {
  invoked = '';
}
if (invoked === realpathSync(self)) process.exit(main(process.argv.slice(2)));
