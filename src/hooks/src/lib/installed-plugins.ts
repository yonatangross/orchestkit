/**
 * What the review-post gate reads to trust the path a skill prints: the plugin
 * folders Claude Code recorded, and the shape of a config dir ("seat") whose
 * plugins folder is a link. Lives in lib/ because it reads the file system
 * (FH-ready rule). Every failure reads as "not trusted".
 */
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { posix } from 'node:path';

const MAX_REGISTRY_BYTES = 4 * 1024 * 1024;

/** Every installPath in <pluginsDir>/installed_plugins.json; none when it is absent, a link or not readable as one. */
export function installPaths(pluginsDir: string): string[] {
  try {
    const file = posix.join(pluginsDir, 'installed_plugins.json');
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_REGISTRY_BYTES) return [];
    const plugins = (JSON.parse(readFileSync(file, 'utf8')) as { plugins?: unknown } | null)?.plugins;
    if (typeof plugins !== 'object' || plugins === null) return [];
    return Object.values(plugins)
      .flatMap((records: unknown) => (Array.isArray(records) ? (records as unknown[]) : []))
      .map((r) => (r as { installPath?: unknown } | null)?.installPath)
      .filter((p): p is string => typeof p === 'string');
  } catch {
    return [];
  }
}

/**
 * Whether <seat>/plugins is a link straight to pluginsDir that only this user
 * can point elsewhere: seat is below home, each folder below home down to it is
 * a real folder (no link) of this user with no write bit for group or others,
 * and the link names pluginsDir itself, not a second link. Not checked: home
 * itself, whose writer reaches ~/.claude too, and ACLs (macOS, POSIX), which
 * can let others write where the mode bits do not.
 */
export function isOwnSeat(seat: string, home: string, pluginsDir: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || !home.startsWith('/') || !seat.startsWith(`${home}/`) || posix.normalize(seat) !== seat) return false;
  try {
    let cur = home;
    for (const name of seat.slice(home.length + 1).split('/')) {
      cur = `${cur}/${name}`;
      const st = lstatSync(cur);
      if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o022) !== 0) return false;
    }
    // readlink throws on a real folder, which is no link to pluginsDir.
    return posix.resolve(seat, readlinkSync(`${seat}/plugins`)) === pluginsDir;
  } catch {
    return false;
  }
}

/**
 * Whether <seat>/.git is a link straight to the .git folder of the config
 * folder that holds pluginsDir. Who controls that repository can already check
 * out other plugin code there, so it moves nothing in the seat that it could
 * not move at the source. A .git that is a folder or a file in the seat, a
 * second link, another target, and a config folder whose own .git is a file or
 * a link (another repository controls it) all read as no.
 */
export function sharesConfigGit(seat: string, pluginsDir: string): boolean {
  const git = posix.join(posix.dirname(pluginsDir), '.git');
  try {
    // readlink throws on anything that is not a link.
    return posix.resolve(seat, readlinkSync(`${seat}/.git`)) === git && lstatSync(git).isDirectory();
  } catch {
    return false;
  }
}
