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

/** Real path of the nearest existing ancestor plus the rest. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(real(up), basename(path));
  }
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

export function isDisposableOrInside(target: string, roots: string[]): boolean {
  const path = real(target);
  const allowed = [...roots, tmpdir(), '/tmp', '/var/tmp'].map((r) => real(resolve(r)));
  return allowed.some((root) => inside(path, root));
}
