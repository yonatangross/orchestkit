/**
 * Notify - Notification Hook (desktop banner + sound in one process)
 *
 * Merge of the former `notification/desktop` and `notification/sound` entries
 * (lean cut): one `run-hook.mjs` process per Notification instead of two.
 * Behaviour is unchanged. Each part keeps its own gate and its own legacy path
 * (ORK_NOTIFY_OSASCRIPT=1 spawns the native notifier or player and returns
 * silent success); this hook only combines what the two used to return
 * separately, in the same order as before (banner first, then the bell):
 *
 * - `desktop.ts` (`desktopNotification`): OSC 777 banner sequence for
 *   permission_prompt, idle_prompt and agent_needs_input.
 * - `sound.ts` (`soundNotification`): BEL for every mapped notification type.
 *
 * Both parts return the top-level `terminalSequence` hook-output field. Claude
 * Code accepts one per hook, so the two strings are concatenated into one.
 * `desktop.ts` and `sound.ts` stay as plain modules, not registered hooks;
 * their tests still cover the parts, `__tests__/notification/notify.test.ts`
 * covers the combination.
 */

import type { HookInput, HookResult, HookContext } from '../types.js';
import { outputSilentSuccess } from '../lib/common.js';
import { outputTerminalSequence } from '../lib/output.js';
import { NOOP_CTX } from '../lib/context.js';
import { desktopNotification } from './desktop.js';
import { soundNotification } from './sound.js';
import { isUserDisabled } from '../lib/user-disabled.js';

export async function notify(input: HookInput, ctx: HookContext = NOOP_CTX): Promise<HookResult> {
  // Two separate hooks used to isolate each part from the other's failure.
  const parts: Array<string | undefined> = [];
  // An opt-out saved under a former hook id still silences that part only.
  try {
    if (!isUserDisabled('notification/desktop')) {
      parts.push((await desktopNotification(input, ctx)).terminalSequence);
    }
  } catch (err) {
    ctx.log('notify', `desktop part failed: ${err instanceof Error ? err.message : String(err)}`, 'warn');
  }
  try {
    if (!isUserDisabled('notification/sound')) {
      parts.push(soundNotification(input, ctx).terminalSequence);
    }
  } catch (err) {
    ctx.log('notify', `sound part failed: ${err instanceof Error ? err.message : String(err)}`, 'warn');
  }

  const sequence = parts
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('');

  return sequence ? outputTerminalSequence(sequence) : outputSilentSuccess();
}
