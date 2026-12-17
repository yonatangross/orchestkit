/**
 * bun install Symlink Guard - PreToolUse Bash, a member of pretool/guards.
 *
 * Where node_modules is a symlink (bin/worktree-reclaim.sh makes such worktrees), `bun install`
 * writes through it into the MAIN repository's tree. This guard denies only when it is certain
 * which node_modules bun writes and that it is a link. Anything it cannot read is allowed, and it
 * never asks: people run `bun install` all day, so one false stop costs more than one missed form.
 *
 * It reads simple commands joined by `&&`, `||`, `;`, `|`, newlines and `( )`, as parsed by
 * lib/shell-tree.ts. The first thing outside that, or a command that is not known to leave the
 * link alone (`unlink node_modules` does not), ends the certainty for all that follows.
 * The facts about bun were measured on Bun 1.4.5; src/hooks/README.md lists the known limits.
 */

import { basename, dirname, join, relative, resolve } from 'node:path';
import type { HookContext, HookInput, HookResult } from '../../types.js';
import { outputDeny, outputSilentSuccess } from '../../lib/common.js';
import { NOOP_CTX } from '../../lib/context.js';
import { readTree, type Command, type Pipeline, type Redirect, type Word } from '../../lib/shell-tree.js';
import { isDirPath, isSymlinkPath, listSubdirs, readTextPath, realpathPath } from '../../lib/fs-probe.js';

const HOOK_NAME = 'bun-install-symlink-guard';

const DEFAULT_DEPS = { isSymlink: isSymlinkPath, isDirectory: isDirPath, realpath: realpathPath, readText: readTextPath, listSubdirs, env: process.env };
export type BunInstallSymlinkGuardDeps = typeof DEFAULT_DEPS;

type Kind = 'install' | 'add' | 'remove' | 'update';
const SUBCOMMANDS = new Map<string, Kind>([
  ['install', 'install'], ['i', 'install'], ['ci', 'install'], ['add', 'add'], ['a', 'add'], ['update', 'update'], ['up', 'update'],
  ['remove', 'remove'], ['rm', 'remove'], ['r', 'remove'], ['uninstall', 'remove'],
]);

/** Flags that leave node_modules written. Any other (--dry-run, --lockfile-only, -g, --help, a typo) is not certain. */
const FLAGS = new Set(['--silent', '--quiet', '--verbose', '--no-progress', '--no-summary', '--no-cache', '--no-verify', '--no-save',
  '--offline', '--prefer-offline', '--ignore-scripts', '--force', '-f', '-y', '--yarn', '--save-text-lockfile']);
/** With one of these, naming a package is an error: the lockfile may not change. */
const FROZEN = new Set(['--production', '--prod', '-p', '--frozen-lockfile']);
const KIND_FLAGS: Record<Kind, Set<string>> = {
  install: new Set([...FROZEN, '-d', '-D', '--dev', '-E', '--exact', '--optional', '--peer']),
  add: new Set(['-d', '-D', '--dev', '-E', '--exact', '--optional', '--peer', '--trust', '--only-missing']),
  remove: new Set(),
  update: new Set(['--latest']),
};
/** Commands that neither touch node_modules nor move the shell, and are expected to succeed. */
const HARMLESS = new Set(['echo', 'pwd', 'true', ':', 'date', 'sleep', 'export']);
const HARMLESS_GIT = new Set(['pull', 'fetch', 'status', 'log', 'branch', 'checkout', 'switch', 'add', 'commit', 'push', 'merge', 'rebase']);
/** Harmless too, but their exit code carries an answer, so what follows on `&&` or `||` may not run. */
const ANSWERS = new Set(['test', '[', 'grep', 'ls', 'cat', 'head', 'tail', 'wc']);
const ANSWERS_GIT = new Set(['rev-parse', 'show']);

/** A word the shell passes on as written, after removing quotes. */
const isPlain = (w: Word): boolean => /^(?:[^\s'"\\$`*?[{]|'[^']*'|"[^"\\$`]*")+$/.test(w.raw) && w.value !== '' && (w.raw[0] !== '~' || /^~(\/[^'"]*)?$/.test(w.raw));
/** A word whose expansion can neither fail nor run or assign anything. */
const isInert = (w: Word): boolean => w.subs.length === 0 && !/\$(\(|\[|\{(?!\w+\}))/.test(w.raw);
const isAssignment = (w: Word): boolean => /^[A-Za-z_]\w*\+?=/.test(w.raw);
/** A PATH value with no quote or backslash that still holds `$PATH`. Two linear scans: one regex for both was quadratic on a line with many `$PATH` and a stray quote. */
const keepsPath = (raw: string): boolean => !/['\\]/.test(raw) && /\$PATH(?!\w)/.test(raw);
/** An assignment that leaves bun, its config files and the lookup of bun as they are. */
const isSafeAssignment = (w: Word): boolean => /^(?!BUN_|NPM_CONFIG_|XDG_)\w+=(?!\()/i.test(w.raw) && isAssignment(w) && (!/^PATH=/i.test(w.raw) || keepsPath(w.raw));

type Manifest = Record<string, unknown> & { workspaces?: string[] | { packages?: string[] }; peerDependenciesMeta?: Record<string, { optional?: boolean }> };

const dependsOn = (manifest: Manifest, fields: string[]): string[] => fields.flatMap((field) => Object.keys((manifest[field] as object | undefined) ?? {})
  // Bun does not install an optional peer.
  .filter((name) => field !== 'peerDependencies' || manifest.peerDependenciesMeta?.[name]?.optional !== true));

/**
 * Config that can make an install write nothing. Naming one of these is enough to allow: the value is not read.
 * Not `globalDir`: measured on Bun 1.4.5, `bun install` still writes the project's node_modules with
 * it set in a project bunfig.toml and in the home one.
 */
const CONFIG_KEYS = /dry-?run|(?<![\w-])(production|dev|omit|optional|peer)(?![\w/-])/i;

/** Bun takes a workspace member only when its package.json has a name. */
const hasName = (manifest: Manifest): boolean => typeof manifest.name === 'string' && manifest.name !== '';
/** Bun's wildcards do not match these directories. */
const isSkipped = (segment: string): boolean => segment[0] === '.' || segment === 'node_modules';

/** The workspace list as a directory and the wildcard after it, or null when it has a pattern this does not read. */
function workspaceGlobs(manifest: Manifest): { dir: string; wild: string }[] | null {
  const list = Array.isArray(manifest.workspaces) ? manifest.workspaces : (manifest.workspaces?.packages ?? []);
  const globs = list.map((glob) => {
    const path = glob.replace(/^\.\//, '').replace(/\/$/, '');
    const dir = path.replace(/(^|\/)\*\*?$/, '');
    return { path, dir, wild: path.slice(dir.length).replace('/', '') };
  });
  return globs.some(({ path, dir }) => /[*?[{!\\]/.test(dir) || path.split('/').some((part) => /^\.{0,2}$/.test(part))) ? null : globs;
}

/** Whether a workspace list names `path`: true, false, or null when that is not certain. */
function isMember(manifest: Manifest, path: string): boolean | null {
  const globs = workspaceGlobs(manifest);
  if (globs === null) return null;
  const matches = globs.flatMap(({ dir, wild }) => {
    if (path === dir) return wild === '*' ? [] : [true];
    const rest = path.startsWith(dir && `${dir}/`) ? path.slice(dir ? dir.length + 1 : 0).split('/') : [];
    return (wild === '**' && rest.length > 0) || (wild === '*' && rest.length === 1) ? [!rest.some(isSkipped)] : [];
  });
  return matches.length === 0 ? false : matches.includes(true) || null;
}

/** Whether the workspace root `dir` certainly has a member. `dir/**` is searched one level deep. */
function hasMember(manifest: Manifest, root: string, deps: BunInstallSymlinkGuardDeps): boolean {
  const paths = (workspaceGlobs(manifest) ?? []).slice(0, 16).flatMap(({ dir, wild }) =>
    wild === '' ? [dir] : deps.listSubdirs(join(root, dir)).filter((name) => !isSkipped(name)).slice(0, 64).map((name) => join(dir, name)));
  return paths.some((path) => hasName(JSON.parse(deps.readText(join(root, path, 'package.json')) ?? '{}') as Manifest));
}

/**
 * The directory whose node_modules bun writes: the nearest package.json, or the workspace root
 * above it that has it as a member. Null when that is not certain or there is nothing to install.
 */
function writeDir(from: string, kind: Kind, packages: string[], frozen: boolean, home: string | undefined, deps: BunInstallSymlinkGuardDeps): string | null {
  const manifestAbove = (start: string): { dir: string; manifest: Manifest } | null => {
    for (let dir = start; ; dir = dirname(dir)) {
      const text = deps.readText(join(dir, 'package.json'));
      if (text !== null) return { dir, manifest: JSON.parse(text) as Manifest };
      if (dir === dirname(dir)) return null;
    }
  };
  const own = manifestAbove(from);
  if (own === null) return null;
  let above = own.dir === dirname(own.dir) ? null : manifestAbove(dirname(own.dir));
  while (above !== null && above.manifest.workspaces === undefined) above = above.dir === dirname(above.dir) ? null : manifestAbove(dirname(above.dir));
  const member = above === null ? false : isMember(above.manifest, relative(above.dir, own.dir));
  if (member === null || (member && !hasName(own.manifest))) return null;
  const listed = dependsOn(own.manifest, ['dependencies', 'optionalDependencies', 'peerDependencies', ...(frozen ? [] : ['devDependencies'])]);
  const named = packages.map((name) => name.replace(/(?!^)@.*$/, ''));
  // A workspace install links every member into the root, so it writes even when nothing has a dependency.
  const writes = kind === 'add' || (kind !== 'install' && named.length > 0 ? named.every((name) => listed.includes(name)) : member || listed.length > 0 || hasMember(own.manifest, own.dir, deps));
  if (!writes) return null;
  const root = member && above !== null ? above.dir : own.dir;
  const configs = [from, root].flatMap((dir) => [join(dir, 'bunfig.toml'), join(dir, '.npmrc')]);
  for (const dir of [home, deps.env.XDG_CONFIG_HOME]) if (dir) configs.push(join(dir, '.bunfig.toml'), join(dir, '.npmrc'));
  if (deps.env.NPM_CONFIG_USERCONFIG) configs.push(deps.env.NPM_CONFIG_USERCONFIG);
  return configs.some((path) => CONFIG_KEYS.test(deps.readText(path) ?? '')) ? null : root;
}

/** The symlinked node_modules a bun command in `command` certainly writes through, or null. */
export function linkedWrite(command: string, cwd: string, deps: BunInstallSymlinkGuardDeps): string | null {
  // `|&` and `&>>` are syntax errors in the Bash 3.2 of macOS, so nothing on the line runs there.
  if (/\|&|&>>/.test(command)) return null;
  const start = deps.realpath(cwd);
  const tree = readTree(command);
  if (start === null || tree.kind !== 'ok') return null;
  const cdpath = Boolean(deps.env.CDPATH) || command.includes('CDPATH');
  // Null when the line may change it: then neither `~` nor bun's home config is known.
  const home = /(?<!\$)HOME/.test(command) ? null : deps.env.HOME;

  // `logical` is the shell's $PWD, `physical` the real directory. `runs`: the next command runs for
  // certain. `orSafe`: the left side of the last `||` is expected to succeed.
  let at = { logical: cwd, physical: start };
  let [runs, orSafe, gitRan] = [true, false, false];
  let found: string | null = null;
  // Reading a directory costs time, and a hook that times out blocks the call: give up well before that.
  let probes = 64;

  /** Where a path leads; 'missing' when it is no directory, null when the shell and the file system may disagree. */
  const enter = (path: string, tilde: boolean): typeof at | 'missing' | null => {
    if (path === '' || probes-- <= 0 || (tilde && !home)) return null;
    const to = tilde ? home + path.slice(1) : path;
    const logical = resolve(at.logical, to);
    const physical = deps.realpath(to[0] === '/' ? to : `${at.physical}/${to}`);
    if (deps.realpath(logical) !== physical) return null;
    return physical !== null && deps.isDirectory(physical) ? { logical, physical } : 'missing';
  };
  /** Whether the shell can write this file, and it is not one this guard reads. */
  const canWrite = (to: Word): boolean => {
    const path = resolve(at.logical, to.value);
    const opens = deps.isDirectory(dirname(path)) === true && deps.isDirectory(path) !== true;
    return isPlain(to) && to.raw[0] !== '~' && opens && !/^(package\.json|\.?bunfig\.toml|\.npmrc|node_modules)$/.test(basename(path));
  };
  const opens = ({ op, target, fd }: Redirect): boolean => {
    if (fd?.[0] === '{') return false;
    if (op === '>&' || op === '<&') return /^[012]$/.test(target.raw);
    return target.raw === '/dev/null' || (['>', '>>', '>|', '&>'].includes(op) && canWrite(target));
  };

  /** Reads the words after `bun`. False when it is not certain what they do. */
  const bun = (args: Word[]): boolean => {
    if (args[0]?.raw === 'test') runs = false;
    if (/^(test|--version|-v)$/.test(args[0]?.raw ?? '')) return true;
    if (home === null || !args.every(isPlain) || probes-- <= 0) return false;
    let kind: Kind | undefined;
    let into: ReturnType<typeof enter> | undefined;
    let frozen = false;
    const packages: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const word = args[i].value;
      if (word.startsWith('--cwd=') && into === undefined) into = enter(word.slice(6), false);
      // Only after the subcommand: `bun --cwd DIR install` looks for a script named install and fails.
      else if (word === '--cwd' && kind !== undefined && into === undefined && i + 1 < args.length) into = enter(args[++i].value, args[i].raw[0] === '~');
      else if (word[0] !== '-' && kind === undefined) {
        kind = SUBCOMMANDS.get(word);
        if (kind === undefined) return false;
      } else if (word[0] !== '-') packages.push(word);
      else if (word !== '--silent' && !(kind !== undefined && (FLAGS.has(word) || KIND_FLAGS[kind].has(word)))) return false;
      else frozen ||= FROZEN.has(word);
    }
    if (kind === 'install' && packages.length > 0) kind = 'add';
    if (kind === undefined || into === null || into === 'missing') return false;
    if (packages.length > 0 ? frozen : kind === 'add' || kind === 'remove') return false;
    const root = writeDir((into ?? at).physical, kind, packages, frozen, home, deps);
    if (root === null) return false;
    const modules = join(root, 'node_modules');
    if (runs && deps.isSymlink(modules) && deps.isDirectory(modules) === true) found ??= modules;
    return true;
  };

  const cd = (args: Word[]): boolean => {
    if (!runs || args.length !== 1 || !isPlain(args[0]) || args[0].value[0] === '-') return false;
    if (cdpath && !/^(\/|~|\.\.?(\/|$))/.test(args[0].raw)) return false;
    const to = enter(args[0].value, args[0].raw[0] === '~');
    // A missing directory: cd fails and the shell stays, unless an earlier git command creates it.
    if (to === null || (to === 'missing' && gitRan)) return false;
    if (to === 'missing') runs = false;
    else at = to;
    return true;
  };

  /** Applies one command to the state. False when everything after it is uncertain. */
  const run = ({ words, group, definition, redirects }: Command, pipedIn: boolean, piped: boolean, separator: string): boolean => {
    if (definition !== undefined || !redirects.every(opens) || !words.every(isInert)) return false;
    if (group !== undefined) {
      if (group.kind !== '(') return false;
      const outer = { at, runs };
      const known = walk(group.list);
      at = outer.at;
      runs &&= outer.runs;
      return known;
    }
    const split = words.findIndex((w) => !isAssignment(w));
    const [name, ...args] = split === -1 ? [] : words.slice(split);
    if (!words.slice(0, split === -1 ? undefined : split).every(isSafeAssignment)) return false;
    if (name === undefined) return words.length > 0;
    if (!isPlain(name)) return false;
    if (ANSWERS.has(name.value)) {
      // `| tail -5` at the end of a pipe succeeds.
      if (!pipedIn || name.value === 'grep' || !args.every((w) => /^(-\w+|\d+)$/.test(w.raw))) runs = false;
      return true;
    }
    switch (name.value) {
      case 'bun': return bun(args);
      case 'cd': return !piped && cd(args);
      case 'exit': return !piped && separator === '||' && orSafe;
      case 'printf': return args[0]?.raw[0] !== '-';
      case 'tee': return pipedIn && args.every((w) => w.raw === '-a' || canWrite(w));
      case 'export': return args.every(isSafeAssignment);
      case 'git':
        gitRan = true;
        if (!ANSWERS_GIT.has(args[0]?.raw ?? '')) return HARMLESS_GIT.has(args[0]?.raw ?? '');
        runs = false;
        return true;
      default: return HARMLESS.has(name.value);
    }
  };

  const walk = (list: Pipeline[]): boolean => {
    const base = runs;
    let separator = '';
    for (const [n, { commands, prefixes, separator: next }] of list.entries()) {
      if (separator === '||') [orSafe, runs] = [runs, false];
      else if (separator !== '&&') {
        runs = base;
        // A trailing `&` sends the whole `&&` list to the background, where it races what follows.
        if (list.slice(n).find((p) => p.separator !== '&&' && p.separator !== '||')?.separator === '&') return false;
      }
      if (prefixes?.length) return false;
      const earlier = found;
      for (const [i, one] of commands.entries()) {
        if (run(one, i > 0, commands.length > 1, separator)) continue;
        // The stages of a pipe run at once: an unknown one may replace the link before bun gets there.
        if (commands.length > 1) found = earlier;
        return false;
      }
      separator = next;
    }
    return true;
  };

  walk(tree.list);
  return found;
}

export function bunInstallSymlinkGuard(input: HookInput, ctx: HookContext = NOOP_CTX, deps: BunInstallSymlinkGuardDeps = DEFAULT_DEPS): HookResult {
  const command = input.tool_input?.command;
  if (typeof command !== 'string' || !command.includes('bun')) return outputSilentSuccess();
  let modules: string | null = null;
  try {
    modules = linkedWrite(command, input.cwd || ctx.projectDir, deps);
  } catch (err) {
    // pretool/guards blocks a guard that throws; this one must allow what it cannot read (a package.json with comments, a named pipe).
    ctx.log(HOOK_NAME, `could not read the command, a package.json or a config file, allowed: ${String(err)}`);
  }
  if (modules === null) return outputSilentSuccess();
  ctx.log(HOOK_NAME, `denied bun install through symlinked ${modules}`);
  return outputDeny(
    `bun may write into the shared tree: ${modules} is a symlink, and bun writes through it into the linked tree ` +
      '(the main repository in a reclaimed worktree) and repoints its workspace links at this one. ' +
      `Run unlink on ${modules} first (it removes only the link), then run the bun command again.`,
  );
}
