/**
 * Security-Critical Hooks Registry
 *
 * Hooks in this set MUST NOT be disabled, skipped, or toggled off.
 * They form the security baseline of OrchestKit.
 *
 * Issue #686: Centralized registry for security hook identification.
 *
 * The 1 security-critical hook (validated by security-critical-hooks.test.ts):
 * 1. auto-approve-safe-bash — Dual-role: rejects dangerous commands via REJECT_PATTERNS first,
 *    then auto-approves known-safe commands. Despite the name, this is a security gate.
 *
 * redact-secrets left this set in the lean cut (2026-12-06). It only warned: it wrote one
 * line to stderr from an async PostToolUse hook, which Claude Code does not show, and
 * returned silent success, so it redacted and blocked nothing.
 *
 * security-command-audit left this set on 2026-12-05 (hook audit, claim 4): it was
 * deleted because it never ran. No hooks.json entry named it, and its only caller
 * fired on PreToolUse Agent while it acted only on Bash, so it wrote no audit line.
 *
 * Complementary (not in this un-disableable set): posttool/secret-handler defaults to
 * AUDIT via ORK_SECRET_HOOK (detect + warn, no blocking); set OFF or REDACT explicitly.
 *
 * SECURITY BASELINE CHANGE, 2026-08-31 (#3835, operator-ordered divergence purge):
 * dangerous-command-blocker, file-guard and git-validator were removed from this
 * set ahead of their deletion. Their opinions now live as permissions.deny rules
 * in the OPERATOR's settings scope (delivered by setup phase 3.6, audited by
 * doctor, gated in CI by tests/ci/restricted-smoke/probe-permission-deny.sh),
 * which CC enforces even under --dangerously-skip-permissions. A plugin
 * settings.json cannot carry them (CC reads only agent/subagentStatusLine), so
 * "un-disableable hook" was never the strongest guarantee available; a native
 * deny rule is. Register: shared/rules/cc-native-first.md, purge rows.
 */

/** Immutable set of security-critical hook names that cannot be toggled off or disabled. */
export const SECURITY_HOOKS = new Set([
  'auto-approve-safe-bash',
] as const);

export type SecurityHookName = typeof SECURITY_HOOKS extends Set<infer T> ? T : never;

/**
 * Check if a hook is security-critical and cannot be disabled.
 */
export function isSecurityCritical(hookName: string): boolean {
  return SECURITY_HOOKS.has(hookName as SecurityHookName);
}

/**
 * Get all security-critical hook names.
 */
export function getSecurityHooks(): readonly string[] {
  return [...SECURITY_HOOKS];
}

/**
 * Check if a hook name is security-critical.
 * @deprecated Use isSecurityCritical() instead. Kept for backward compatibility.
 */
export function isSecurityHook(hookName: string): boolean {
  return SECURITY_HOOKS.has(hookName as SecurityHookName);
}

/**
 * Assert that a hook can be toggled. Throws if the hook is security-critical.
 * Use this in any hook toggle/disable logic.
 */
export function assertCanToggle(hookName: string): void {
  if (SECURITY_HOOKS.has(hookName as SecurityHookName)) {
    throw new Error(
      `Cannot disable security-critical hook '${hookName}'. ` +
        `Security hooks (${[...SECURITY_HOOKS].join(', ')}) are permanently enabled.`
    );
  }
}
