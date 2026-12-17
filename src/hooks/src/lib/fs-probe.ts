/**
 * Small filesystem probes for handlers that must not import node:fs
 * themselves (FH-ready policy, .claude/rules/hooks-development.md): the
 * handler takes these through an injected deps object.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';

/**
 * The names of the real subdirectories of `path` (symbolic links are not followed or listed), or []
 * when it cannot be listed. Used by guards that search a tree for a link; a symlinked directory
 * is not entered, so the search cannot loop.
 */
export function listSubdirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * True when `path` is a symbolic link (the link itself, not its target).
 * A missing path (ENOENT, ENOTDIR) is not a link. Any other lstat error means
 * the path could not be inspected, and answers true so a guard built on this
 * fails closed rather than letting a destructive command through.
 */
export function isSymlinkPath(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return !(code === 'ENOENT' || code === 'ENOTDIR');
  }
}

/**
 * The physical path of `path` with every symlink in it dereferenced, or null
 * when it cannot be resolved (a missing component, a dangling link). Used by
 * guards that model `cd -P`, which fails when any component does not exist;
 * the null carries that failure so the caller fails closed.
 */
export function realpathPath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * True when `path` is a directory, false when it exists and is not one, null
 * when the answer cannot be had (a missing path, a permission error). Used by
 * guards that model `cd`: a resolved destination that is a regular file fails
 * the cd with ENOTDIR, and an answer the probe cannot give leaves the move
 * unestablished, so the caller fails closed either way.
 */
export function isDirPath(path: string): boolean | null {
  try {
    return statSync(path).isDirectory();
  } catch {
    return null;
  }
}

/** More than any package.json or config file needs. */
const MAX_TEXT_BYTES = 1024 * 1024;

/**
 * The text of a small config file, or null when there is none. Throws when something is there that
 * cannot be read as one: a named pipe (reading it would wait for a writer), a directory, a file
 * over the cap, no permission. The caller decides what an unreadable file means.
 */
export function readTextPath(path: string): string | null {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  if (!stat.isFile() || stat.size > MAX_TEXT_BYTES) throw new Error(`not a small regular file: ${path}`);
  return readFileSync(path, 'utf8');
}
