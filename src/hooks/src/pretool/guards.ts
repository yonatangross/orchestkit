/**
 * The one PreToolUse process: every harm-prevention check for Bash, Write and Edit.
 * Order: secret guard, destructive guard, network egress guard, clean-install
 * symlink guard, headless deferral. A deny wins over a defer, a defer over an ask.
 * A guard that throws blocks the call (it could not decide). A Bash line that
 * cannot be read at all asks before it runs.
 */

import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputAsk, outputDeny, outputSilentSuccess } from '../lib/common.js';
import { readCommand } from '../lib/shell-words.js';
import { NOOP_CTX } from '../lib/context.js';
import { headlessDefer } from '../permission/headless-defer.js';
import { destructiveGuard } from './destructive-guard.js';
import { secretGuard } from './secret-guard.js';
import { networkEgressGuard } from './bash/network-egress-guard.js';
import { npmCiSymlinkGuard } from './bash/npm-ci-symlink-guard.js';

type Guard = (input: HookInput, ctx: HookContext) => HookResult;

export const GUARDS: ReadonlyArray<{ name: string; fn: Guard; bashOnly: boolean }> = [
  { name: 'secret-guard', fn: secretGuard, bashOnly: false },
  { name: 'destructive-guard', fn: destructiveGuard, bashOnly: false },
  { name: 'network-egress-guard', fn: networkEgressGuard, bashOnly: true },
  { name: 'npm-ci-symlink-guard', fn: npmCiSymlinkGuard, bashOnly: true },
  { name: 'headless-defer', fn: headlessDefer, bashOnly: true },
];

export function guards(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  let deferred: HookResult | null = null;
  let asked: HookResult | null = null;
  for (const guard of GUARDS) {
    if (guard.bashOnly && input.tool_name !== 'Bash') continue;
    try {
      const result = guard.fn(input, ctx);
      const decision = result.hookSpecificOutput?.permissionDecision;
      if (decision === 'deny') return result;
      if (decision === 'defer') deferred ??= result;
      if (decision === 'ask') asked ??= result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.log('guards', `${guard.name} failed, blocking: ${message}`, 'warn');
      return outputDeny(`The ${guard.name} check could not run (${message}). Blocked because a security check that cannot decide must not allow the call.`);
    }
  }
  // A Bash line the reader cannot parse (an unbalanced quote) was not judged: ask, never allow silently.
  // Ask is not a deny: a person confirms it, and it stays out of the way of a line they meant.
  if (input.tool_name === 'Bash' && !deferred && !asked && readCommand(input.tool_input?.command || '') === null) {
    return outputAsk('This command could not be read (an unbalanced quote or similar), so the security checks could not judge it. Check it, then confirm or fix the quoting.');
  }
  return deferred ?? asked ?? outputSilentSuccess();
}
