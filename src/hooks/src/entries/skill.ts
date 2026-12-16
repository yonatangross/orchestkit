/**
 * skill hooks entry point: hooks a skill registers in its own frontmatter.
 * Today only the review-pr skill's gate. It has its own bundle because it runs only
 * while that skill is active, and in pretool.mjs it took about 30 percent of the bundle.
 */

import { reviewPostGate } from '../skill/review-post-gate.js';
import type { HookFn } from '../types.js';

export const hooks: Record<string, HookFn> = {
  'skill/review-post-gate': reviewPostGate,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { buildContext } from '../lib/context.js';
