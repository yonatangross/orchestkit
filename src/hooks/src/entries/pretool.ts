/**
 * pretool hooks entry point
 */

import { guards } from '../pretool/guards.js';
import { elicitationGuard } from '../elicitation/elicitation-guard.js';
import { outputElicitationBlock } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { reviewPostGate } from '../skill/review-post-gate.js';
import type { HookFn } from '../types.js';

/** An elicitation guard that throws declines the form: it could not decide. */
function elicitationGuardFailClosed(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  try {
    return elicitationGuard(input, ctx);
  } catch (error) {
    return outputElicitationBlock(`The elicitation check could not run (${error instanceof Error ? error.message : String(error)}), so the form was declined.`);
  }
}

export const hooks: Record<string, HookFn> = {
  'pretool/guards': guards,
  'elicitation/elicitation-guard': elicitationGuardFailClosed,
  'skill/review-post-gate': reviewPostGate,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { buildContext } from '../lib/context.js';
