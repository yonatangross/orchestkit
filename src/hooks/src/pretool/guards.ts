/**
 * Checks Bash, Write and Edit before tool use and injected Bash commands while a skill loads.
 * Order: secret guard, destructive guard, network egress guard, the npm and
 * bun symlink guards, headless deferral. A deny wins over a defer, a defer over an ask.
 * A guard that throws blocks the call (it could not decide). A Bash call without
 * a command string is denied, and so is a Bash line that readCommand cannot read
 * (neither guard could judge it).
 */

import { Script } from 'node:vm';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputAsk, outputDefer, outputDeny, outputSilentSuccess } from '../lib/common.js';
import { LIMITS, type Limits } from '../lib/shell-runs.js';
import { readCommand } from '../lib/shell-words.js';
import { NOOP_CTX } from '../lib/context.js';
import { headlessDefer } from '../permission/headless-defer.js';
import { destructiveGuard } from './destructive-guard.js';
import { secretGuard } from './secret-guard.js';
import { networkEgressGuard } from './bash/network-egress-guard.js';
import { npmCiSymlinkGuard } from './bash/npm-ci-symlink-guard.js';
import { bunInstallSymlinkGuard } from './bash/bun-install-symlink-guard.js';

type Guard = (input: HookInput, ctx: HookContext, limits: Limits) => HookResult;

export const GUARDS: ReadonlyArray<{ name: string; fn: Guard; bashOnly: boolean }> = [
  { name: 'secret-guard', fn: secretGuard, bashOnly: false },
  { name: 'destructive-guard', fn: destructiveGuard, bashOnly: false },
  { name: 'network-egress-guard', fn: networkEgressGuard, bashOnly: true },
  { name: 'npm-ci-symlink-guard', fn: (input, ctx) => npmCiSymlinkGuard(input, ctx), bashOnly: true },
  { name: 'bun-install-symlink-guard', fn: (input, ctx) => bunInstallSymlinkGuard(input, ctx), bashOnly: true },
  { name: 'headless-defer', fn: headlessDefer, bashOnly: true },
];

// Only this fixed call runs in the VM. Command text stays data in the closure.
// The wall watchdog interrupts synchronous JS, a regexp or a blocking wait when
// no CPU checkpoint can run. Leave two seconds for the host to receive the reply.
const check = new Script('judge()');
export const WALK_TIMEOUT_REASON = `A shell walk reached its ${LIMITS.deadline} ms CPU limit.`;
const TIMEOUT = new Error('guard time budget');
const wallTimeout = () => outputDeny('The watchdog stopped the security checks at the elapsed time limit.');

export function guards(input: HookInput, ctx: HookContext = NOOP_CTX, budgetMs = 2000, wallMs = 8000, disabled: ReadonlySet<string> = new Set()): HookResult {
  if (wallMs < 1) return wallTimeout();
  const wallEnd = performance.now() + wallMs;
  try {
    const end = LIMITS.now() + budgetMs;
    // A local timeout still raises Stop inside the walker. Keep judging the
    // other readings and guards so a later denial or deferral still wins.
    let walkTimedOut = false;
    const limits: Limits = {
      ...LIMITS,
      now() {
        const cpu = LIMITS.now();
        if (cpu >= end) throw TIMEOUT;
        return cpu;
      },
      onTimeout() { walkTimedOut = true; },
    };
    const result: HookResult = check.runInNewContext({ judge: () => judge(input, ctx, limits, disabled) }, { timeout: Math.floor(wallMs) });
    limits.now(); // include the final parse and the return from a native call
    if (performance.now() >= wallEnd) return wallTimeout();
    const decision = result.hookSpecificOutput?.permissionDecision;
    if (!walkTimedOut || decision === 'deny') return result;
    return decision === 'defer' ? outputDefer(WALK_TIMEOUT_REASON) : outputAsk(WALK_TIMEOUT_REASON);
  } catch (error) {
    if (error === TIMEOUT) return outputDeny(`The security checks reached their shared ${budgetMs} ms CPU limit.`);
    if ((error as NodeJS.ErrnoException)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return wallTimeout();
    return outputDeny('The security checks could not run. The command was blocked.');
  }
}

function judge(input: HookInput, ctx: HookContext, limits: Limits, disabled: ReadonlySet<string>): HookResult {
  if (input.tool_name === 'Bash' && typeof input.tool_input?.command !== 'string') {
    return outputDeny('This Bash call has no command text, so the security check could not run. Blocked because a check that cannot decide must not allow the call.');
  }
  let deferred: HookResult | null = null;
  let asked: HookResult | null = null;
  for (const guard of GUARDS) {
    if (disabled.has(guard.name.replace(/-/g, '_'))) continue;
    if (guard.bashOnly && input.tool_name !== 'Bash') continue;
    limits.now();
    try {
      const result = guard.fn(input, ctx, limits);
      const decision = result.hookSpecificOutput?.permissionDecision;
      if (decision === 'deny') return result;
      if (decision === 'defer') deferred ??= result;
      if (decision === 'ask') asked ??= result;
    } catch (error) {
      if (error === TIMEOUT) throw error;
      const message = error instanceof Error ? error.message : String(error);
      ctx.log('guards', `${guard.name} failed, blocking: ${message}`, 'warn');
      // A fixed reason, like the runner's outer path: the error text can quote the payload, so it
      // goes to the hook log only.
      return outputDeny(`The ${guard.name} check could not run. Blocked because a security check that cannot decide must not allow the call.`);
    }
  }
  // A Bash line the reader cannot parse (an unbalanced quote) was not judged by either guard: block it.
  if ((!disabled.has('secret_guard') || !disabled.has('destructive_guard')) && input.tool_name === 'Bash' && readCommand(input.tool_input?.command || '') === null) {
    return outputDeny('This command could not be read (an unbalanced quote or similar), so the secret and destructive checks could not judge it. Fix the quoting and run it again.');
  }
  return deferred ?? asked ?? outputSilentSuccess();
}
