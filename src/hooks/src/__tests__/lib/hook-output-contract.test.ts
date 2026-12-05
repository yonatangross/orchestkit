/**
 * Hook output contract (lane O, 2026-12-05 hook audit).
 *
 * Each block pins one envelope against the Claude Code hooks reference
 * (https://code.claude.com/docs/en/hooks.md) and against a live probe on
 * CC 2.1.337 (headless `claude -p`, throwaway project, haiku):
 *
 * - continue:false "stops processing entirely". A PreToolUse deny that also
 *   carries it ended the turn (stop_reason tool_use, empty result); the same
 *   deny with continue:true let Claude read the reason and answer.
 */

import { describe, expect, test } from 'vitest';
import { outputDeny, outputDenyAndStop } from '../../lib/output.js';

describe('claim 1: a PreToolUse deny keeps the turn', () => {
  test('outputDeny denies the call without stopping Claude', () => {
    const result = outputDeny('no network egress to example.invalid');
    expect(result.continue).toBe(true);
    expect(result).not.toHaveProperty('stopReason');
    expect(result.hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'no network egress to example.invalid',
    });
  });

  test('outputDenyAndStop is the one explicit deny that also ends the turn', () => {
    const result = outputDenyAndStop('goal budget spent');
    expect(result.continue).toBe(false);
    expect(result.stopReason).toBe('goal budget spent');
    expect(result.hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'goal budget spent',
    });
  });
});
