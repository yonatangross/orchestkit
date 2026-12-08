/**
 * pretool hooks entry point
 */

import { guards } from '../pretool/guards.js';
import { elicitationGuard } from '../elicitation/elicitation-guard.js';
import { reviewPostGate } from '../skill/review-post-gate.js';
import type { HookFn } from '../types.js';

export const hooks: Record<string, HookFn> = {
  'pretool/guards': guards,
  'elicitation/elicitation-guard': elicitationGuard,
  'skill/review-post-gate': reviewPostGate,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { buildContext } from '../lib/context.js';
