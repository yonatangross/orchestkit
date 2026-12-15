/**
 * Where a recursive delete may go: strictly inside the worktree, an added
 * directory or a temp directory. A target this cannot resolve is unknown, and
 * unknown is allowed.
 */

import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { LITERAL_DOLLAR } from './shell-words.js';

/** The directory holding `.git` at or above `start`, else `start`. */
export function worktreeRoot(start: string): string {
  let dir = resolve(start);
  while (!existsSync(join(dir, '.git'))) {
    const up = dirname(dir);
    if (up === dir) return resolve(start);
    dir = up;
  }
  return dir;
}

/**
 * Where deletes are allowed: the launch project's worktree, plus the worktree
 * the shell sits in when that is a real repo. The home directory and the file
 * system root are never a worktree, wherever the shell has gone.
 */
const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml'];
const isProject = (dir: string): boolean => PROJECT_MARKERS.some((m) => existsSync(join(dir, m)));

export function deleteRoots(launchDir: string, cwd: string, added: string[]): string[] {
  // A launch directory that is no project (a folder of many repos, /Users) is not a delete root.
  const launch = worktreeRoot(launchDir);
  const roots = [...(isProject(launch) ? [launch] : []), ...added];
  const here = worktreeRoot(cwd);
  if (existsSync(join(here, '.git'))) roots.push(here);
  return roots.map((r) => resolve(r)).filter((r) => r !== resolve(homedir()) && r !== sep);
}

/**
 * What resolving paths may cost. `step` runs before each file system call, so a caller can count it and stop.
 * `cache` holds paths already resolved for this command, missing ancestors included.
 */
export interface PathProbe {
  cache: Map<string, string>;
  step: () => void;
}
const CACHED = 4096;
export const pathProbe = (step: () => void = () => {}): PathProbe => ({ cache: new Map(), step });

/** Real path of the nearest existing ancestor plus the rest. A loop, so a deep path cannot exhaust the stack. */
function real(path: string, probe: PathProbe): string {
  // Past PATH_MAX no part exists: resolve the part that can, then add the rest.
  if (path.length > 4096) {
    const cut = Math.max(path.lastIndexOf('/', 4096), 0);
    return join(real(path.slice(0, cut) || '/', probe), path.slice(cut + 1));
  }
  const missing: string[] = [];
  let dir = path;
  let found = probe.cache.get(dir);
  while (found === undefined) {
    probe.step();
    try {
      found = realpathSync(dir);
    } catch {
      const up = dirname(dir);
      if (up === dir) found = dir;
      else {
        missing.push(dir);
        dir = up;
        found = probe.cache.get(dir);
      }
    }
  }
  if (probe.cache.size < CACHED) probe.cache.set(dir, found);
  // Each missing level resolves to its parent's real path plus its own name.
  for (let i = missing.length - 1; i >= 0; i--) {
    found = join(found, basename(missing[i]));
    if (probe.cache.size < CACHED) probe.cache.set(missing[i], found);
  }
  return found;
}

/** A shell word as an absolute path, or null when it cannot be known. */
export function resolveTarget(word: string, cwd: string | null): string | null {
  const expanded = word
    .replace(/^~(?=$|\/)/, homedir())
    .replace(/^\$(?:HOME\b|\{HOME\})/, homedir())
    .replace(/^\$(?:PWD\b|\{PWD\})/, cwd ?? '$PWD')
    .replace(/^\$(?:TMPDIR\b|\{TMPDIR\})/, tmpdir());
  // Any other expansion hides the path.
  if (/[$`]/.test(expanded) || expanded.startsWith('~')) return null;
  const literal = expanded.replaceAll(LITERAL_DOLLAR, '$');
  // A glob deletes inside the directory before its first wildcard.
  const glob = literal.search(/[*?[{]/);
  const path = glob < 0 ? literal : literal.slice(0, literal.lastIndexOf('/', glob) + 1) || '.';
  if (!path.startsWith('/') && cwd === null) return null;
  const absolute = resolve(cwd ?? '/', path);
  // `dir/*` empties dir: judge it as something inside dir.
  return glob < 0 ? absolute : join(absolute, '_');
}

const inside = (path: string, root: string): boolean => path.startsWith(root.endsWith(sep) ? root : root + sep);

export function isDisposableOrInside(target: string, roots: string[], probe: PathProbe = pathProbe()): boolean {
  const path = real(target, probe);
  const allowed = [...roots, tmpdir(), '/tmp', '/var/tmp'].map((r) => real(resolve(r), probe));
  return allowed.some((root) => inside(path, root));
}
