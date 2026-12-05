/**
 * Agent Hooks Entry Point
 *
 * Hooks that are agent-specific (safety checks, validation)
 * Bundle: agent.mjs (~15 KB estimated)
 */

// Re-export types and utilities
export * from '../types.js';
export * from '../lib/common.js';
export * from '../lib/guards.js';

// Agent hooks (0). The four deleted 2026-08-31 (#3835 purge wave 1:
// block-writes, ci-safety-check, deployment-safety-check,
// migration-safety-check) were dead since #3461: reachable only through
// agent-frontmatter `hooks:`, which CC ignores. The last one,
// security-command-audit, was deleted 2026-12-05 (hook audit, claim 4): no
// hooks.json entry named it, and its one live caller ran on PreToolUse Agent
// while the handler only acted on Bash, so it never wrote a line. The bundle
// stays as an empty registry until its removal is decided.

import type { HookFn } from '../types.js';

/**
 * Agent hooks registry
 */
export const hooks: Record<string, HookFn> = {};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

// Phase 4: HookContext DI
export { buildContext } from '../lib/context.js';
