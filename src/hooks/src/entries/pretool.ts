/**
 * pretool hooks entry point. The review-pr skill's gate (skill/review-post-gate) has its
 * own bundle, src/entries/skill.ts, so this one stays under the 256 KiB per-file line.
 */

import { Script } from 'node:vm';
import { guards } from '../pretool/guards.js';
import { elicitationGuard } from '../elicitation/elicitation-guard.js';
import { outputElicitationBlock } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import type { HookContext, HookInput, HookResult } from '../types.js';
import type { HookFn } from '../types.js';

// Only this fixed call runs in the VM, which can stop a regexp that takes too long. The runner
// waits up to 2.75 s for the input, so this leaves time to answer inside the 5 s hook timeout.
const check = new Script('judge()');
const ELICITATION_MS = 1000;

/** An elicitation guard that throws or takes too long declines the form: it could not decide. */
function elicitationGuardFailClosed(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  try {
    return check.runInNewContext({ judge: () => elicitationGuard(input, ctx) }, { timeout: ELICITATION_MS });
  } catch {
    // No error text: it can quote the form.
    return outputElicitationBlock('The elicitation check could not run, so the form was declined.');
  }
}

// Both registrations use the same bundle entry, including on the previous
// release. The runner sets the event from argv and enforces its output contract.
export const commandGuardIds = {
  PreToolUse: 'pretool/guards',
  PreSkillShellCommand: 'pretool/guards',
} as const;

export const hooks: Record<string, HookFn> = {
  'pretool/guards': guards,
  'elicitation/elicitation-guard': elicitationGuardFailClosed,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { WALK_TIMEOUT_REASON } from '../pretool/guards.js';
export { buildContext } from '../lib/context.js';
