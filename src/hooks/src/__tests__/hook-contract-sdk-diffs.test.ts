/**
 * Pins what ork's output contract and guard do on the four places where the
 * contract differs from the Agent SDK's typed hook outputs. Two were settled by
 * live runs on CC 2.1.353 (2026-12-19); two are still open:
 *
 *   1. SubagentStart        SDK types additionalContext. Live run: delivered to
 *                           the subagent. ork now allows it (reviewed exception).
 *   2. PreSkillShellCommand SDK types permissionDecision, permissionDecisionReason
 *                           and updatedInput; ork's KEY_EVENTS does not list them.
 *                           Live run inconclusive; unchanged.
 *   3. PostToolUseFailure   ork's KEY_EVENTS lists updatedToolOutput; SDK types do
 *                           not. Live run: Claude Code replaced the failed tool's
 *                           result. Kept as a KEY_EVENTS reviewed exception.
 *   4. PostCompact          no SDK output variant; ork keeps hookEventName as a
 *                           reviewed exception. Live run inconclusive; unchanged.
 *
 * Evidence for 1 and 3 lives in spec/cc-output-keys.spec.yml. Change 2 or 4
 * only from a live run, then update the matching case here.
 *
 * sanitizeOutput enforces only hookEventName and additionalContext. KEY_EVENTS
 * has no runtime reader, so differences 2 and 3 change no hook output; the
 * cases below prove that by passing the keys through on both sides of the
 * KEY_EVENTS line.
 */
import { describe, it, expect } from 'vitest';
import { sanitizeOutput } from '../../bin/output-guard.mjs';
import {
  ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS,
  ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED,
  EVENTS_WITH_ADDITIONAL_CONTEXT,
  EVENTS_WITH_HOOK_EVENT_NAME,
  HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS,
  KEY_EVENTS,
  KEY_EVENTS_REVIEWED_EXCEPTIONS,
} from '../../bin/cc-output-keys.generated.mjs';

type Out = { continue?: boolean; decision?: string; reason?: string; hookSpecificOutput?: Record<string, unknown> };

const guard = (event: string, hookSpecificOutput: Record<string, unknown>): Out =>
  sanitizeOutput({ continue: true, hookSpecificOutput }, event) as Out;

describe('difference 1: SubagentStart additionalContext', () => {
  it('contract lists SubagentStart for hookEventName and additionalContext', () => {
    expect(EVENTS_WITH_HOOK_EVENT_NAME.has('SubagentStart')).toBe(true);
    expect(EVENTS_WITH_ADDITIONAL_CONTEXT.has('SubagentStart')).toBe(true);
  });

  it('is a trace-and-observe reviewed exception, not a schema-only entry', () => {
    expect(ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS.has('SubagentStart')).toBe(true);
    expect(ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED.has('SubagentStart')).toBe(false);
  });

  it('guard passes the context through unchanged', () => {
    const envelope = { hookEventName: 'SubagentStart', additionalContext: 'ctx' };
    const out = guard('SubagentStart', envelope);
    expect(out.hookSpecificOutput).toEqual(envelope);
    expect(out.continue).toBe(true);
  });
});

describe('difference 2: PreSkillShellCommand decision keys', () => {
  it('KEY_EVENTS does not list PreSkillShellCommand for the SDK-typed keys', () => {
    for (const key of ['permissionDecision', 'permissionDecisionReason', 'updatedInput']) {
      expect(KEY_EVENTS.get(key)?.has('PreSkillShellCommand')).toBe(false);
    }
  });

  it('guard still passes a deny through, because KEY_EVENTS is not enforced', () => {
    const envelope = {
      hookEventName: 'PreSkillShellCommand',
      permissionDecision: 'deny',
      permissionDecisionReason: 'r',
    };
    expect(guard('PreSkillShellCommand', envelope).hookSpecificOutput).toEqual(envelope);
  });

  it('guard passes updatedInput through (CC documents it as a block, never applied)', () => {
    const envelope = { hookEventName: 'PreSkillShellCommand', updatedInput: { command: 'x' } };
    expect(guard('PreSkillShellCommand', envelope).hookSpecificOutput).toEqual(envelope);
  });

  it('guard leaves the documented top-level block untouched', () => {
    const out = sanitizeOutput({ continue: true, decision: 'block', reason: 'r' }, 'PreSkillShellCommand') as Out;
    expect(out).toEqual({ continue: true, decision: 'block', reason: 'r' });
  });
});

describe('difference 3: PostToolUseFailure updatedToolOutput', () => {
  it('KEY_EVENTS lists PostToolUseFailure for updatedToolOutput', () => {
    expect(KEY_EVENTS.get('updatedToolOutput')?.has('PostToolUseFailure')).toBe(true);
  });

  it('the pair is a KEY_EVENTS reviewed exception', () => {
    expect(KEY_EVENTS_REVIEWED_EXCEPTIONS.get('updatedToolOutput')?.has('PostToolUseFailure')).toBe(true);
  });

  it('every KEY_EVENTS reviewed exception is also asserted by KEY_EVENTS', () => {
    for (const [key, events] of KEY_EVENTS_REVIEWED_EXCEPTIONS) {
      for (const event of events) expect(KEY_EVENTS.get(key)?.has(event), `${key} on ${event}`).toBe(true);
    }
  });

  it('guard passes the key through on PostToolUseFailure', () => {
    const envelope = { hookEventName: 'PostToolUseFailure', updatedToolOutput: 'masked' };
    expect(guard('PostToolUseFailure', envelope).hookSpecificOutput).toEqual(envelope);
  });
});

describe('difference 4: PostCompact hookEventName exception', () => {
  it('PostCompact is a reviewed exception with no content key of its own', () => {
    expect(HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS.has('PostCompact')).toBe(true);
    expect(EVENTS_WITH_ADDITIONAL_CONTEXT.has('PostCompact')).toBe(false);
    for (const events of KEY_EVENTS.values()) expect(events.has('PostCompact')).toBe(false);
  });

  it('every PostCompact envelope the contract can describe ends name-only and is dropped', () => {
    expect(guard('PostCompact', { hookEventName: 'PostCompact' }).hookSpecificOutput).toBeUndefined();
    expect(
      guard('PostCompact', { hookEventName: 'PostCompact', additionalContext: 'c' }).hookSpecificOutput
    ).toBeUndefined();
  });
});
