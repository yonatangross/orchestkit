// Make one temp folder and remove exactly that folder: the module behind in-own-temp.mjs.
import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';

/** Device and inode of a real folder; undefined for a link, a file or nothing. */
function identity(folder) {
  const stat = lstatSync(folder, { bigint: true, throwIfNoEntry: false });
  return stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : undefined;
}

/**
 * `shown` is the path as the caller spells the parent, for TMPDIR. `folder` is the same place
 * with every link resolved, and is the only path that is ever changed or removed.
 */
export function makeOwn(tmp) {
  const parent = realpathSync(tmp);
  // The name is short: a unix socket path has a limit of about 104 bytes on macOS.
  const folder = mkdtempSync(path.join(parent, 'ork.'));
  return { shown: path.join(path.resolve(tmp), path.basename(folder)), folder, parent, folderId: identity(folder), parentId: identity(parent) };
}

/** True while both the folder and its parent are the very ones makeOwn saw. */
function isOwn(own) {
  return Boolean(own?.folderId && own.parentId) && path.dirname(own.folder) === own.parent && own.folder !== own.parent
    && identity(own.parent) === own.parentId && identity(own.folder) === own.folderId;
}

function makeWritable(folder) {
  chmodSync(folder, 0o700);
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) makeWritable(path.join(folder, entry.name));
  }
}

/** Remove the folder. On a refusal or a failure it prints one line and returns false. */
export function removeOwn(own) {
  const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
  try {
    if (isOwn(own)) {
      try {
        rmSync(own.folder, options);
      } catch {
        // A fixture may hold a read-only folder.
        if (isOwn(own)) makeWritable(own.folder);
        if (isOwn(own)) rmSync(own.folder, options);
      }
      if (identity(own.folder) === undefined) return true;
    } else if (own && path.dirname(own.folder) === own.parent && identity(own.parent) === own.parentId && lstatSync(own.folder, { throwIfNoEntry: false }) === undefined) {
      return true; // the command removed it itself
    }
    console.error(`in-own-temp: ${own?.folder} is not the folder made here any more; nothing was removed`);
  } catch (err) {
    console.error(`in-own-temp: could not remove ${own.folder}: ${err.message}`);
  }
  return false;
}
