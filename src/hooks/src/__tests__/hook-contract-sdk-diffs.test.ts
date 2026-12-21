/**
 * Pins what ork's output contract and guard do on the four places where the
 * contract differed from the Agent SDK's typed hook outputs. All four are
 * settled by live runs on CC 2.1.353 (1 and 3 on 2026-12-19, 2 and 4 on
 * 2026-12-20):
 *
 *   1. SubagentStart        SDK types additionalContext. Live run: delivered to
 *                           the subagent. ork now allows it (reviewed exception).
 *   2. PreSkillShellCommand SDK types permissionDecision, permissionDecisionReason
 *                           and updatedInput. Live run: deny blocks, allow adds
 *                           nothing, updatedInput is turned into a deny and never
 *                           applied. ork now lists the two decision keys and
 *                           leaves updatedInput out (a reviewed exclusion).
 *   3. PostToolUseFailure   ork's KEY_EVENTS lists updatedToolOutput; SDK types do
 *                           not. Live run: Claude Code replaced the failed tool's
 *                           result. Kept as a KEY_EVENTS reviewed exception.
 *   4. PostCompact          no SDK output variant. Live run: Claude Code rejects
 *                           {hookEventName: PostCompact} like a made-up event.
 *                           ork removed it from EVENTS_WITH_HOOK_EVENT_NAME and
 *                           from the reviewed exceptions.
 *
 * Evidence for all four lives in spec/cc-output-keys.spec.yml. Change a case
 * only from a new live run, then update the spec first.
 *
 * sanitizeOutput enforces only hookEventName and additionalContext. KEY_EVENTS
 * has no runtime reader, so differences 2 and 3 change no hook output; the
 * cases below prove that by passing the keys through on both sides of the
 * KEY_EVENTS line. Difference 4 does reach the guard: PostCompact now fails
 * Rule 1 (event does not consume hookSpecificOutput) instead of the name-only
 * drop. For a name-only envelope the emitted output is the same either way; an
 * envelope that declares the PostCompact label now fails even when another
 * event fired.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  KEY_EVENTS_REVIEWED_EXCLUSIONS,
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
  it('KEY_EVENTS lists PreSkillShellCommand for permissionDecision and permissionDecisionReason', () => {
    expect(KEY_EVENTS.get('permissionDecision')?.has('PreSkillShellCommand')).toBe(true);
    expect(KEY_EVENTS.get('permissionDecisionReason')?.has('PreSkillShellCommand')).toBe(true);
  });

  it('KEY_EVENTS keeps updatedInput off PreSkillShellCommand (CC turns it into a deny, never applies it)', () => {
    expect(KEY_EVENTS.get('updatedInput')?.has('PreSkillShellCommand')).toBe(false);
    expect(KEY_EVENTS.get('updatedInput')).toEqual(new Set(['PreToolUse']));
  });

  it('the decision keys are not a reviewed exception: the SDK types them, so the declared source agrees', () => {
    for (const key of ['permissionDecision', 'permissionDecisionReason', 'updatedInput']) {
      expect(KEY_EVENTS_REVIEWED_EXCEPTIONS.get(key)?.has('PreSkillShellCommand') ?? false).toBe(false);
    }
  });

  it('PreSkillShellCommand takes hookSpecificOutput but no additionalContext', () => {
    expect(EVENTS_WITH_HOOK_EVENT_NAME.has('PreSkillShellCommand')).toBe(true);
    expect(EVENTS_WITH_ADDITIONAL_CONTEXT.has('PreSkillShellCommand')).toBe(false);
  });

  it('guard passes a deny through unchanged', () => {
    const envelope = {
      hookEventName: 'PreSkillShellCommand',
      permissionDecision: 'deny',
      permissionDecisionReason: 'r',
    };
    expect(guard('PreSkillShellCommand', envelope).hookSpecificOutput).toEqual(envelope);
  });

  it('guard repairs a missing hookEventName on a deny', () => {
    const out = guard('PreSkillShellCommand', { permissionDecision: 'deny', permissionDecisionReason: 'r' });
    expect(out.hookSpecificOutput).toEqual({
      hookEventName: 'PreSkillShellCommand',
      permissionDecision: 'deny',
      permissionDecisionReason: 'r',
    });
  });

  it('guard still passes updatedInput through: KEY_EVENTS is not enforced, and CC blocks on it', () => {
    const envelope = { hookEventName: 'PreSkillShellCommand', updatedInput: { command: 'x' } };
    expect(guard('PreSkillShellCommand', envelope).hookSpecificOutput).toEqual(envelope);
  });

  it('guard leaves the documented top-level block untouched', () => {
    const out = sanitizeOutput({ continue: true, decision: 'block', reason: 'r' }, 'PreSkillShellCommand') as Out;
    expect(out).toEqual({ continue: true, decision: 'block', reason: 'r' });
  });
});

describe('KEY_EVENTS reviewed exclusions', () => {
  // The module is hand-mirrored from the spec; read the spec's list so a sync
  // that lands on one side only fails here.
  const spec = readFileSync(join(__dirname, '../../../../spec/cc-output-keys.spec.yml'), 'utf8');
  const block = /\nkey_events_reviewed_exclusions:\n((?: .*\n|\n)*)/.exec(spec)?.[1] ?? '';
  const entries = block
    .split(/^ {2}- /m)
    .slice(1)
    .map((entry) => Object.fromEntries([...entry.matchAll(/^ *(\w+): "?(.*?)"?$/gm)].map((m) => [m[1], m[2]])));

  it('updatedInput on PreSkillShellCommand is excluded', () => {
    expect(KEY_EVENTS_REVIEWED_EXCLUSIONS.get('updatedInput')?.has('PreSkillShellCommand')).toBe(true);
  });

  it('the module lists exactly the pairs the spec lists', () => {
    const fromModule = [...KEY_EVENTS_REVIEWED_EXCLUSIONS].flatMap(([key, events]) =>
      [...events].map((event) => `${key} @ ${event}`),
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(fromModule.sort()).toEqual(entries.map((e) => `${e.key} @ ${e.event}`).sort());
  });

  it('every spec entry carries a reason and evidence', () => {
    for (const e of entries) {
      expect(e.reason, `${e.key} @ ${e.event} reason`).toBeTruthy();
      expect(e.evidence, `${e.key} @ ${e.event} evidence`).toBeTruthy();
    }
  });

  it('no excluded pair is also in KEY_EVENTS', () => {
    for (const [key, events] of KEY_EVENTS_REVIEWED_EXCLUSIONS) {
      for (const event of events) expect(KEY_EVENTS.get(key)?.has(event) ?? false, `${key} on ${event}`).toBe(false);
    }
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

describe('difference 4: PostCompact hookEventName', () => {
  it('PostCompact is out of the contract entirely', () => {
    expect(EVENTS_WITH_HOOK_EVENT_NAME.has('PostCompact')).toBe(false);
    expect(HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS.has('PostCompact')).toBe(false);
    expect(EVENTS_WITH_ADDITIONAL_CONTEXT.has('PostCompact')).toBe(false);
    for (const events of KEY_EVENTS.values()) expect(events.has('PostCompact')).toBe(false);
  });

  it('no hookEventName reviewed exception remains', () => {
    expect(HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS.size).toBe(0);
  });

  it('guard drops every PostCompact envelope and keeps the outer output', () => {
    for (const envelope of [
      { hookEventName: 'PostCompact' },
      { hookEventName: 'PostCompact', additionalContext: 'c' },
      { additionalContext: 'c' },
      { hookEventName: 'PostCompact', permissionDecision: 'deny' },
    ]) {
      const out = guard('PostCompact', envelope);
      expect(out.hookSpecificOutput, JSON.stringify(envelope)).toBeUndefined();
      expect(out.continue).toBe(true);
    }
  });

  it('guard does not inject a PostCompact label into a nameless envelope', () => {
    const out = sanitizeOutput({ continue: true, hookSpecificOutput: {} }, 'PostCompact') as Out;
    expect(out.hookSpecificOutput).toBeUndefined();
  });
});
