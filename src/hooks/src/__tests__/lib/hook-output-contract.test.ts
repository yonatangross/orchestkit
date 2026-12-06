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
 * - SubagentStop blocks with top-level decision:"block" plus reason. A hook
 *   returning {continue:false, stopReason} let the subagent stop anyway and
 *   never showed it the reason; {decision:"block", reason} kept it working.
 */

import { describe, expect, test } from 'vitest';
import {
  outputConfigChangeBlock,
  outputDeny,
  outputDenyAndStop,
  outputElicitationBlock,
  outputPostToolBlock,
  outputStopBlock,
  outputStopSession,
} from '../../lib/output.js';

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

describe('claim 2: event blocks use decision:"block", not continue:false', () => {
  const decisionBuilders = [
    ['outputStopBlock (Stop, SubagentStop)', outputStopBlock],
    ['outputPostToolBlock (PostToolUse)', outputPostToolBlock],
    ['outputElicitationBlock (Elicitation)', outputElicitationBlock],
  ] as const;

  test.each(decisionBuilders)('%s is exactly {continue:true, decision:"block", reason}', (_name, build) => {
    expect(build('fix the import first')).toEqual({ continue: true, decision: 'block', reason: 'fix the import first' });
  });

  test.each(decisionBuilders)('%s never halts the session', (_name, build) => {
    const result = build('r');
    expect(result.continue).toBe(true);
    expect(result).not.toHaveProperty('stopReason');
  });

  // CC discards systemMessage and continue on ConfigChange and shows nobody
  // the reason (hooks reference; reviewer R2, 2026-12-05), so the builder
  // carries no field that claims to reach the user.
  test('outputConfigChangeBlock skips the reload and carries no dead user-facing field', () => {
    expect(outputConfigChangeBlock('credential key in settings')).toEqual({
      continue: true,
      decision: 'block',
      reason: 'credential key in settings',
    });
  });

  test('outputStopSession is the explicit whole-session halt', () => {
    expect(outputStopSession('budget spent')).toEqual({ continue: false, stopReason: 'budget spent' });
  });

  test('the generic outputBlock is gone, so a caller must name its event', async () => {
    const mod: Record<string, unknown> = await import('../../lib/output.js');
    expect(mod.outputBlock).toBeUndefined();
  });
});

// Claim 3: advisory text must not grant permission. Measured on CC 2.1.337 in
// default permission mode: `touch` behind a PreToolUse hook returning
// {additionalContext, permissionDecision:'allow'} ran with no prompt (the file
// was created); the same hook without permissionDecision got "needs approval".
describe('claim 3: advisory context carries no permission decision', () => {
  test('the allow-plus-context builder is gone', async () => {
    const mod: Record<string, unknown> = await import('../../lib/output.js');
    expect(mod.outputAllowWithContext).toBeUndefined();
  });

  test('the Workflow advisor (a tool-dispatcher primary, passed to CC unchanged) only advises', async () => {
    const { workflowAgentTypeAdvisor } = await import('../../pretool/task/workflow-agenttype-advisor.js');
    const script = "const a = await agent('review the diff')\nconst b = await agent('verify')\n";
    const result = workflowAgentTypeAdvisor({ tool_name: 'Workflow', session_id: 's', tool_input: { script } });
    expect(result.hookSpecificOutput?.additionalContext).toContain('untyped');
    expect(result.hookSpecificOutput).not.toHaveProperty('permissionDecision');
    expect(result.continue).toBe(true);
  });
});
