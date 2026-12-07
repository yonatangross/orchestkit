/**
 * Whether the user disabled a hook id in ~/.claude/hook-overrides.json.
 *
 * run-hook.mjs only checks the id it was invoked with. A merged hook calls this
 * with each former id, so an opt-out saved before the merge keeps working.
 * User scope only, like the runner: a project cannot disable hooks (#4220 AF-12).
 * Not for security hooks, which are never disableable.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getHomeDir } from './paths.js';

export function isUserDisabled(hookId: string): boolean {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(getHomeDir(), '.claude', 'hook-overrides.json'), 'utf-8'),
    );
    if (typeof parsed !== 'object' || parsed === null || !('disabled' in parsed)) return false;
    return Array.isArray(parsed.disabled) && parsed.disabled.includes(hookId);
  } catch {
    // No file, or an unreadable one: nothing is disabled.
    return false;
  }
}
