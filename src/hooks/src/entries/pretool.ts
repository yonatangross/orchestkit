/**
 * pretool hooks entry point
 */

import { guards } from '../pretool/guards.js';
import type { HookFn } from '../types.js';

export const hooks: Record<string, HookFn> = {
  'pretool/guards': guards,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { buildContext } from '../lib/context.js';
