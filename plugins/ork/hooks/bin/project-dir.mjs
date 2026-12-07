/**
 * Resolve a hook's project directory from the payload `cwd` (#5614).
 *
 * `cwd` follows every `cd` in the session, so taking it as the project
 * directory dropped hook state (.claude/state, logs, HANDOFF.md) into whatever
 * folder the shell sat in. Walk up instead, to the first of:
 *   1. a git top level (a repo or a linked worktree), or
 *   2. CLAUDE_PROJECT_DIR, when `cwd` is inside it. The walk never passes it.
 * With neither, `cwd` stands. The home directory is never picked up from below,
 * so a dotfiles repo in $HOME cannot widen the project to everything.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

export function projectDirFromCwd(cwd, envDir, home = homedir()) {
  if (!isAbsolute(cwd)) return cwd;
  const start = resolve(cwd);
  const env = envDir && isAbsolute(envDir) ? resolve(envDir) : null;
  const insideEnv = env !== null && (start === env || start.startsWith(env + sep));
  for (let dir = start; ; dir = dirname(dir)) {
    if (insideEnv && dir === env) return dir;
    if (dir === resolve(home) && dir !== start) return cwd;
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}
