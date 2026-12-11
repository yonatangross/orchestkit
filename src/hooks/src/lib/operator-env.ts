/**
 * A setting only the person running Claude Code can make: it is read from the `env` block of the user's own settings
 * file, never from the process environment, which a project's settings file also fills. A settings file that lies inside
 * the project (a project that points HOME or CLAUDE_CONFIG_DIR at itself) is refused.
 */

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, sep } from 'node:path';

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function operatorSetting(name: string, projectDirs: ReadonlyArray<string | undefined>): string | undefined {
  try {
    const file = realpathSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'));
    // A session started in the real home directory has the user's own file inside it: that one is allowed.
    const ownHome = real(userInfo().homedir);
    for (const dir of projectDirs) {
      if (dir && real(dir) !== ownHome && file.startsWith(real(dir) + sep)) return undefined;
    }
    if (typeof process.getuid === 'function' && statSync(file).uid !== process.getuid()) return undefined;
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))?.env?.[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}
