/**
 * Checks Bash, Write and Edit before tool use and injected shell commands while a skill loads.
 * Order: secret guard, destructive guard, network egress guard, the npm and
 * bun symlink guards, headless deferral. A deny wins over a defer, a defer over an ask.
 * A guard that throws blocks the call (it could not decide). A Bash call without
 * a command string is denied, and so is a Bash line that readCommand cannot read
 * (neither guard could judge it).
 */

import { Script } from 'node:vm';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputDeny, outputSilentSuccess } from '../lib/common.js';
import { readCommand } from '../lib/shell-words.js';
import { NOOP_CTX } from '../lib/context.js';
import { headlessDefer } from '../permission/headless-defer.js';
import { destructiveGuard } from './destructive-guard.js';
import { secretGuard } from './secret-guard.js';
import { networkEgressGuard } from './bash/network-egress-guard.js';
import { npmCiSymlinkGuard } from './bash/npm-ci-symlink-guard.js';
import { bunInstallSymlinkGuard } from './bash/bun-install-symlink-guard.js';

type Guard = (input: HookInput, ctx: HookContext) => HookResult;

export const GUARDS: ReadonlyArray<{ name: string; fn: Guard; bashOnly: boolean }> = [
  { name: 'secret-guard', fn: secretGuard, bashOnly: false },
  { name: 'destructive-guard', fn: destructiveGuard, bashOnly: false },
  { name: 'network-egress-guard', fn: networkEgressGuard, bashOnly: true },
  { name: 'npm-ci-symlink-guard', fn: npmCiSymlinkGuard, bashOnly: true },
  { name: 'bun-install-symlink-guard', fn: bunInstallSymlinkGuard, bashOnly: true },
  { name: 'headless-defer', fn: headlessDefer, bashOnly: true },
];

// The runner may already have spent 5 s reading stdin. Leave room for startup
// and printing the verdict inside the hook's 10 s timeout. The individual walk
// limits still apply, but cannot extend this one deadline.
const BUDGET_MS = 2000;
// An event loop timer cannot interrupt synchronous JS or a single slow regexp.
// Only this fixed call runs in the VM. Command text stays data in the closure.
const check = new Script('judge()');

export function guards(input: HookInput, ctx: HookContext = NOOP_CTX, budgetMs = BUDGET_MS): HookResult {
  const end = performance.now() + budgetMs;
  try {
    const result: HookResult = check.runInNewContext({ judge: () => judge(input, ctx) }, { timeout: budgetMs });
    // A synchronous native call may return only after the deadline.
    if (performance.now() < end) return result;
  } catch {
    // This includes a timeout and failure to start the check. Never echo the input.
  }
  return outputDeny('The security checks could not finish within their time budget. Split the call into smaller steps and try again.');
}

function judge(input: HookInput, ctx: HookContext): HookResult {
  if (input.tool_name === 'Bash' && typeof input.tool_input?.command !== 'string') {
    return outputDeny('This Bash call has no command text, so the security check could not run. Blocked because a check that cannot decide must not allow the call.');
  }
  let deferred: HookResult | null = null;
  let asked: HookResult | null = null;
  for (const guard of GUARDS) {
    if (guard.bashOnly && input.tool_name !== 'Bash') continue;
    try {
      const result = guard.fn(input, ctx);
      const decision = result.hookSpecificOutput?.permissionDecision;
      if (decision === 'deny') return result;
      if (decision === 'defer') deferred ??= result;
      if (decision === 'ask') asked ??= result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.log('guards', `${guard.name} failed, blocking: ${message}`, 'warn');
      // A fixed reason, like the runner's outer path: the error text can quote the payload, so it
      // goes to the hook log only.
      return outputDeny(`The ${guard.name} check could not run. Blocked because a security check that cannot decide must not allow the call.`);
    }
  }
  // A Bash line the reader cannot parse (an unbalanced quote) was not judged by either guard: block it.
  if (input.tool_name === 'Bash' && readCommand(input.tool_input?.command || '') === null) {
    return outputDeny('This command could not be read (an unbalanced quote or similar), so the secret and destructive checks could not judge it. Fix the quoting and run it again.');
  }
  return deferred ?? asked ?? outputSilentSuccess();
}
