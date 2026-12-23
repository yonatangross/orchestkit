import { buildContext } from '../lib/context.js';
import { reviewRoot, reviewSession, reviewing } from '../skill/review-session.js';
import { reviewPostGate, pinnedReviewGate } from '../skill/review-post-gate.js';
import type { HookFn } from '../types.js';

export const hooks: Record<string, HookFn> = {
  'skill/review-session': reviewSession,
  'skill/review-post-gate': reviewPostGate,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { buildContext };

// Only registered entry points use the session marker. The core gate keeps
// its existing contract for direct consumers and verdict comparisons.
export function scopedReview(input: Parameters<typeof reviewPostGate>[0], root: string) {
  if (!reviewing(input)) return { continue: true, suppressOutput: true };
  const command = input.tool_input?.command;
  return pinnedReviewGate(input, reviewRoot(root, typeof command === 'string' ? command : ''), buildContext());
}
