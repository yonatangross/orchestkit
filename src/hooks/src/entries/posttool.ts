/**
 * posttool hooks entry point
 */

import { mcpOutputTransform } from '../posttool/mcp-output-transform.js';
import { secretHandler } from '../posttool/secret-handler.js';
import type { HookFn } from '../types.js';

// The runner checks the loaded bundle because alpha can ship an older transform.
export const supportsMcpKeepSecretResults = true;

export const hooks: Record<string, HookFn> = {
  'posttool/mcp-output-transform': mcpOutputTransform,
  'posttool/secret-handler': secretHandler,
};

export function getHook(name: string): HookFn | undefined {
  return hooks[name];
}

export function listHooks(): string[] {
  return Object.keys(hooks);
}

export { buildContext } from '../lib/context.js';
