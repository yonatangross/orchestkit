/**
 * Pattern Sync Pull - SessionStart Hook
 * CC 2.1.7 Compliant: silent on success with suppressOutput
 *
 * Distills learned-patterns.json into the tiny cache the PermissionRequest hot
 * path reads. The global merge branch (~/.claude/global-patterns.json into the
 * project file) was removed in the lean cut: its only writer,
 * lifecycle/pattern-sync-push, was deleted with the first hook cull, so the
 * file it read was never refreshed.
 *
 * Part of Cross-Project Patterns (#48)
 */

import type { HookInput, HookResult, HookContext } from '../types.js';
import { outputSilentSuccess } from '../lib/common.js';
import { distillLearnedPatterns } from '../lib/learned-patterns-cache.js';
import { NOOP_CTX } from '../lib/context.js';

/**
 * Check if slow hooks should be skipped
 */
function shouldSkipSlowHooks(): boolean {
  return process.env.ORCHESTKIT_SKIP_SLOW_HOOKS === '1';
}

/**
 * Pattern sync pull hook
 */
export function patternSyncPull(_input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  // Bypass if slow hooks are disabled
  if (shouldSkipSlowHooks()) {
    ctx.log('pattern-sync-pull', 'Skipping pattern sync (ORCHESTKIT_SKIP_SLOW_HOOKS=1)');
    return outputSilentSuccess();
  }

  // P4-B3: distill learned-patterns.json into the tiny cache the
  // PermissionRequest hot path (permission/learning-tracker) reads instead of
  // parsing the full file.
  try {
    const written = distillLearnedPatterns();
    ctx.log(
      'pattern-sync-pull',
      written ? 'Distilled learned-patterns cache' : 'No learned-patterns source — cache invalidated',
    );
  } catch {
    // Advisory only — never fail SessionStart over the cache
  }

  return outputSilentSuccess();
}
