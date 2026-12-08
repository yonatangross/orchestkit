/**
 * The one PreToolUse process: secret guard, then destructive guard.
 * A deny wins over an ask. A guard that throws allows the call.
 */

import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputSilentSuccess } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import { destructiveGuard } from './destructive-guard.js';
import { secretGuard } from './secret-guard.js';

export function guards(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  let asked: HookResult | null = null;
  for (const guard of [secretGuard, destructiveGuard]) {
    try {
      const result = guard(input, ctx);
      const decision = result.hookSpecificOutput?.permissionDecision;
      if (decision === 'deny') return result;
      if (decision === 'ask') asked ??= result;
    } catch (error) {
      ctx.log('guards', `guard failed, allowing: ${error instanceof Error ? error.message : String(error)}`, 'warn');
    }
  }
  return asked ?? outputSilentSuccess();
}
