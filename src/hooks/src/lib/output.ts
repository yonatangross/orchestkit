/**
 * Pure output builders and string utilities — zero side effects, zero I/O.
 *
 * Phase 2 of the common.ts decomposition. Every export here is a pure function:
 * it depends only on its arguments (and the HookResult / HookInput types),
 * never on node:fs, node:path, node:child_process, process.env, or any
 * external module.  This makes the entire file trivially testable and
 * tree-shakeable.
 */

import type { HookResult, HookInput, HookEvent } from '../types.js';

// -----------------------------------------------------------------------------
// Output Builders (CC 2.1.7+ compliant)
// -----------------------------------------------------------------------------

/**
 * Output silent success - hook completed without errors, no user-visible output
 */
export function outputSilentSuccess(): HookResult {
  return { continue: true, suppressOutput: true };
}

/**
 * Output a terminal escape sequence via CC's top-level `terminalSequence`
 * field (#1847). Command hooks only; macOS/Linux terminals.
 *
 * SECURITY: callers MUST sanitize any untrusted text embedded in the
 * sequence before building it (strip control chars + `;` OSC field
 * delimiters) — this builder does not inspect the sequence.
 */
export function outputTerminalSequence(sequence: string): HookResult {
  return { continue: true, suppressOutput: true, terminalSequence: sequence };
}

/**
 * Output silent allow - PreToolUse permission hook approves silently.
 * #1910: hookEventName is required. Without it CC's envelope validator rejects
 * the hookSpecificOutput ("missing required field hookEventName") and drops the
 * decision silently.
 *
 * PreToolUse ONLY. A PermissionRequest hook must use
 * outputPermissionRequestAllow() instead: the two events answer with different
 * keys and a PreToolUse labelled permissionDecision is inert on
 * PermissionRequest (F11 / SC47).
 */
export function outputSilentAllow(): HookResult {
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
    },
  };
}

/**
 * Output silent allow for a PermissionRequest hook (F11 / SC47).
 *
 * PermissionRequest answers with a nested `decision` object, NOT with the
 * PreToolUse `permissionDecision` string. Per CC's hook reference
 * (PermissionRequest decision control):
 *
 *   {"hookSpecificOutput": {"hookEventName": "PermissionRequest",
 *                           "decision": {"behavior": "allow"}}}
 *
 * and the same reference states "Only the `decision` object can grant or deny
 * the request". The three auto-approve hooks on this event previously returned
 * outputSilentAllow(), whose PreToolUse label plus permissionDecision matches
 * neither half of that contract, so every auto-approval they computed was
 * dropped and the user was prompted anyway.
 *
 * CC still evaluates deny and ask rules after an allow, so this grants the
 * request without overriding a matching deny rule.
 */
export function outputPermissionRequestAllow(): HookResult {
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow' },
    },
  };
}

// -----------------------------------------------------------------------------
// Block builders, one per event family (2026-12-05 hook audit)
//
// There is no generic "block". The old outputBlock() returned only
// {continue:false, stopReason} for every event. Per the hooks reference
// (https://code.claude.com/docs/en/hooks.md, "Decision control") that field
// means "Claude stops processing entirely"; the events below block through a
// top-level `decision: "block"` plus `reason` instead. Measured on CC 2.1.337:
// a SubagentStop hook returning {continue:false} let the subagent stop anyway
// and never showed it the reason; {decision:"block", reason} kept it working.
//
// The decision builders carry `continue: true` (CC's default, and HookResult
// requires the field), so a block is told from a pass by `decision`, never by
// `continue`. PreToolUse uses outputDeny(); a deliberate session halt uses
// outputStopSession(). Shapes enforced by __tests__/lib/hook-output-contract.test.ts.
// -----------------------------------------------------------------------------

function decisionBlock(reason: string): HookResult {
  return { continue: true, decision: 'block', reason };
}

/**
 * Stop / SubagentStop: prevent the stop. `reason` "tells Claude why it should
 * continue" (hooks reference, Stop decision control). CC overrides the block
 * after eight consecutive stop-hook continuations; a caller should still
 * check `stop_hook_active` to avoid spending those eight turns.
 * Under asyncRewake, run-hook.mjs turns this into exit 2 with `reason` on stderr.
 */
export function outputStopBlock(reason: string): HookResult {
  return decisionBlock(reason);
}

/**
 * PostToolUse: the tool already ran. `decision: "block"` adds `reason` next to
 * the tool result for Claude; it does not undo the call.
 * Under asyncRewake, run-hook.mjs turns this into exit 2 with `reason` on stderr.
 */
export function outputPostToolBlock(reason: string): HookResult {
  return decisionBlock(reason);
}

/**
 * ConfigChange: skip the settings or skill reload. CC accepts `reason` but
 * never shows it ("A blocked change surfaces no message to you or to
 * Claude"), so the reason also rides in the universal `systemMessage`, the
 * user-facing warning field. `policy_settings` changes cannot be blocked.
 */
export function outputConfigChangeBlock(reason: string): HookResult {
  return { ...decisionBlock(reason), systemMessage: reason };
}

/**
 * Elicitation / ElicitationResult: decline. A top-level `decision: "block"`
 * overrides any `action` in the same output; CC discards `reason` and
 * `continue` on this event.
 */
export function outputElicitationBlock(reason: string): HookResult {
  return decisionBlock(reason);
}

/**
 * Stop Claude entirely (`continue: false`, `stopReason` shown to the user).
 * Only for a hook whose purpose is to halt the session; it is not a block of
 * the current event, and on PreToolUse it does not deny the call.
 */
export function outputStopSession(reason: string): HookResult {
  return {
    continue: false,
    stopReason: reason,
  };
}

/**
 * Where outputWithContext reads the event label from: the hook's own input
 * (preferred, it carries the event CC actually fired) or a literal event for a
 * hook that only ever runs on one event.
 */
export type ContextEventSource = HookEvent | Pick<HookInput, 'hook_event'>;

/**
 * Output with additionalContext (CC 2.1.9).
 *
 * The event label is REQUIRED and comes from the caller (#4683). It used to
 * default to 'PostToolUse', so every PreToolUse, Setup, SubagentStart, Stop and
 * skill-frontmatter loader that forgot the argument shipped a PostToolUse label
 * on a different event and CC dropped its context. When the source is an input
 * whose event is missing or 'unknown', the label is omitted: run-hook's output
 * guard then stamps the firing event (Rule 0) instead of guessing here.
 *
 * #865: Empty/whitespace-only content is silently dropped to save tokens.
 */
export function outputWithContext(ctx: string, source: ContextEventSource): HookResult {
  if (!ctx?.trim()) return outputSilentSuccess();
  const hookEventName = resolveContextEvent(source);
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      ...(hookEventName ? { hookEventName } : {}),
      additionalContext: ctx,
    },
  };
}

function resolveContextEvent(source: ContextEventSource): HookEvent | undefined {
  if (typeof source === 'string') return source;
  const ev: unknown = source?.hook_event;
  return typeof ev === 'string' && ev !== '' && ev !== 'unknown' ? (ev as HookEvent) : undefined;
}

// -----------------------------------------------------------------------------
// outputNotify — consistently-formatted hook advisories (#1292)
// -----------------------------------------------------------------------------

export interface NotifyOptions {
  /** Hook prefix shown in brackets. E.g. "thrash-detector". Required. */
  prefix: string;
  /** Event name used for hookSpecificOutput. Defaults to 'PostToolUse'. */
  event?: 'PostToolUse' | 'PreToolUse' | 'UserPromptSubmit' | 'SubagentStop';
  /** Max width to wrap at. Defaults to 80 characters. */
  maxWidth?: number;
}

/**
 * Wrap `text` at word boundaries to fit within `maxWidth`. Preserves
 * existing newlines (treats them as hard breaks). Lines already under
 * the width pass through unchanged.
 */
export function wrapAt(text: string, maxWidth: number): string {
  if (maxWidth <= 0 || !text) return text;
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph.length <= maxWidth) {
      out.push(paragraph);
      continue;
    }
    // Word-wrap
    const words = paragraph.split(/(\s+)/);
    let line = '';
    for (const word of words) {
      if (line.length + word.length <= maxWidth) {
        line += word;
      } else {
        if (line.length > 0) out.push(line.replace(/\s+$/, ''));
        // A single word longer than maxWidth gets hard-split
        if (word.length > maxWidth) {
          let rest = word;
          while (rest.length > maxWidth) {
            out.push(rest.slice(0, maxWidth));
            rest = rest.slice(maxWidth);
          }
          line = rest;
        } else {
          line = word.replace(/^\s+/, '');
        }
      }
    }
    if (line.length > 0) out.push(line.replace(/\s+$/, ''));
  }
  return out.join('\n');
}

/**
 * Format and emit a hook advisory with a consistent shape:
 *
 *   [prefix] <wrapped message body>
 *
 * Lines are word-wrapped at `opts.maxWidth` (default 80). The prefix
 * is prepended to the first line only. Returns a HookResult suitable
 * for any additionalContext-bearing event.
 *
 * Empty/whitespace-only messages are silently dropped (returns
 * outputSilentSuccess) to match the other builders' behavior.
 *
 * Usage:
 *   return outputNotify(
 *     'You edited auth.py 4 times in the last 10 events.',
 *     { prefix: 'thrash-detector', event: 'UserPromptSubmit' },
 *   );
 */
export function outputNotify(message: string, opts: NotifyOptions): HookResult {
  if (!message?.trim()) return outputSilentSuccess();
  const maxWidth = opts.maxWidth ?? 80;
  const prefix = `[${opts.prefix}] `;

  // First line gets the prefix; subsequent lines indent to align visually.
  const indent = ' '.repeat(prefix.length);
  const firstLineBudget = Math.max(10, maxWidth - prefix.length);
  const body = wrapAt(message.trim(), firstLineBudget);
  const lines = body.split('\n');
  const first = `${prefix}${lines[0] ?? ''}`;
  const rest = lines.slice(1).map(l => `${indent}${l}`);
  const formatted = [first, ...rest].join('\n');

  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: opts.event ?? 'PostToolUse',
      additionalContext: formatted,
    },
  };
}

/**
 * Output with additionalContext for UserPromptSubmit hooks (CC 2.1.9)
 * hookEventName is REQUIRED for UserPromptSubmit
 * #865: Empty/whitespace-only content is silently dropped to save tokens.
 */
export function outputPromptContext(ctx: string): HookResult {
  if (!ctx?.trim()) return outputSilentSuccess();
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: ctx,
    },
  };
}

/**
 * Output with additionalContext + sessionTitle for UserPromptSubmit hooks (CC 2.1.94)
 *
 * Sets the display name shown in the prompt bar and remote sessions.
 * If ctx is empty, returns a title-only result so hooks can set a title
 * without injecting context. If title is empty/whitespace, falls back to
 * outputPromptContext (no title update).
 *
 * CC 2.1.94 introduced hookSpecificOutput.sessionTitle for UserPromptSubmit
 * hooks. Useful for surfacing branch, effort level, or active skill in the
 * title bar so long-running sessions are identifiable in the prompt bar,
 * --resume picker, and /remote-control session list.
 */
export function outputPromptContextWithTitle(ctx: string, title: string): HookResult {
  const trimmedTitle = title?.trim();
  // No title — fall back to plain context injection
  if (!trimmedTitle) return outputPromptContext(ctx);

  // Title-only (no context) — still valid per CC 2.1.94 spec
  if (!ctx?.trim()) {
    return {
      continue: true,
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        sessionTitle: trimmedTitle,
      },
    };
  }

  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: ctx,
      sessionTitle: trimmedTitle,
    },
  };
}

/**
 * Output with additionalContext for SessionStart hooks.
 *
 * Pins to the cached system-prompt prefix instead of re-injecting every turn
 * (UserPromptSubmit re-injects on every prompt → N× token cost). Allow-listed
 * by hooks/bin/output-guard.mjs after #1822.
 *
 * Empty/whitespace-only content is silently dropped to save tokens (#865).
 */
export function outputSessionStartContext(ctx: string): HookResult {
  if (!ctx?.trim()) return outputSilentSuccess();
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: ctx,
    },
  };
}

/**
 * Output with user notification + Claude context (CC 2.1.9+)
 * Issue #278: Dual-channel output for three-tier UX
 *
 * @param userMessage - Brief message shown to user via systemMessage (optional)
 * @param claudeContext - Full context for Claude via additionalContext (optional)
 * @returns HookResult with appropriate channels set
 *
 * Usage:
 * - Both set: User sees notification, Claude gets context
 * - Only claudeContext: Silent injection (Claude-only)
 * - Only userMessage: User notification without context
 */
export function outputWithNotification(
  userMessage: string | undefined,
  claudeContext: string | undefined
): HookResult {
  const result: HookResult = {
    continue: true,
    suppressOutput: true,
  };

  // #865: Only surface if non-empty (mirrors claudeContext guard)
  if (userMessage?.trim()) {
    result.systemMessage = userMessage;
  }

  // #865: Only inject if claudeContext is non-empty
  if (claudeContext?.trim()) {
    result.hookSpecificOutput = {
      hookEventName: 'UserPromptSubmit',
      additionalContext: claudeContext,
    };
  }

  return result;
}

/**
 * Output allow with additionalContext - permission hook approves with context (CC 2.1.9)
 */
export function outputAllowWithContext(ctx: string, systemMessage?: string): HookResult {
  const result: HookResult = {
    continue: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: ctx,
      permissionDecision: 'allow',
    },
  };

  if (systemMessage) {
    result.systemMessage = systemMessage;
  } else {
    result.suppressOutput = true;
  }

  return result;
}

/**
 * Non-blocking PreToolUse advisory: warn the USER and nudge CLAUDE, without
 * making any permission decision (#2947).
 *
 * The two fields are NOT redundant; they are different audiences:
 *   - `systemMessage`      -> "Warning message shown to the user" (per CC docs)
 *   - `additionalContext`  -> injected into Claude's context window
 * A user-only message cannot change Claude's behavior, and a Claude-only
 * context injection leaves the user wondering why nothing happened. An
 * advisory hook that wants to alter future tool calls needs both.
 *
 * Deliberately omits `permissionDecision`. Per CC's hook reference, an
 * omitted decision is equivalent to `defer`: the normal permission flow
 * still applies, so this neither approves nor blocks. Using `allow` here
 * would skip the interactive permission prompt as a side effect of a
 * cosmetic lint.
 *
 * `suppressOutput` is intentionally left alone: it hides hook STDOUT from
 * the transcript and has no effect on `systemMessage`, so forcing it false
 * would only surface the raw JSON envelope as noise.
 */
export function outputPreToolAdvisory(message: string): HookResult {
  if (!message?.trim()) return outputSilentSuccess();
  return {
    continue: true,
    systemMessage: message,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: message,
    },
  };
}

/**
 * Non-blocking PreToolUse hint for CLAUDE only, without any permission
 * decision (#4652).
 *
 * Use this when the text is advice for the model (how to shape the next tool
 * call) and the user has nothing to act on. outputPreToolAdvisory also sets
 * `systemMessage`, which repeats the same paragraph in the user's transcript
 * on every hit. Like outputPreToolAdvisory it omits `permissionDecision`, so
 * the normal permission flow still applies.
 */
export function outputPreToolModelHint(message: string): HookResult {
  if (!message?.trim()) return outputSilentSuccess();
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: message,
    },
  };
}

/**
 * Output error message - only use when there's an actual problem
 */
export function outputError(message: string): HookResult {
  return { continue: true, systemMessage: message };
}

/**
 * Output warning message via JSON stdout -- visible to both user and Claude (CC 2.1.7+).
 * Use this when Claude needs to see and act on the warning (e.g., cost advice, quality gates).
 */
export function outputWarning(message: string): HookResult {
  return { continue: true, systemMessage: `\u26a0 ${message}` };
}

/**
 * PreToolUse deny: block this tool call and hand the reason to Claude.
 *
 * The deny lives in hookSpecificOutput.permissionDecision; CC shows
 * permissionDecisionReason to Claude, which can then pick another route. It
 * deliberately carries no `continue:false`: per the hooks reference that field
 * makes "Claude stop processing entirely", so a deny that also set it ended the
 * whole turn on every guard hit (measured on CC 2.1.337: stop_reason tool_use,
 * empty result; enforced by __tests__/lib/hook-output-contract.test.ts).
 *
 * A dispatcher that merges member results must short-circuit on
 * permissionDecision 'deny', not only on `continue === false`.
 */
export function outputDeny(reason: string): HookResult {
  return {
    continue: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

/**
 * PreToolUse deny that ALSO ends Claude's turn (`continue:false`).
 *
 * Only for a hook whose job is to stop the session, such as the /goal budget
 * brake (lib/goal-run.ts), where a plain deny was measured to loop. Every guard
 * that only refuses one call uses outputDeny().
 */
export function outputDenyAndStop(reason: string): HookResult {
  return {
    continue: false,
    stopReason: reason,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

/**
 * Output ask - escalate to user for confirmation (CC 2.1.69)
 * For gray-zone commands that are dangerous but sometimes legitimate.
 * CC shows a permission prompt instead of silently blocking.
 */
export function outputAsk(reason: string): HookResult {
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: reason,
    },
  };
}

/**
 * Output defer - pauses headless session for later --resume (CC 2.1.89)
 * PreToolUse returns {decision:"defer"} to pause -p mode execution
 */
export function outputDefer(reason: string): HookResult {
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'defer',
      permissionDecisionReason: reason,
    },
  };
}

/**
 * Output with updatedInput - modifies tool input before execution (CC 2.1.25)
 * Canonical way to modify tool inputs from PreToolUse hooks
 */
export function outputWithUpdatedInput(updatedInput: Record<string, unknown>): HookResult {
  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput,
    },
  };
}

// -----------------------------------------------------------------------------
// Context Extraction
// -----------------------------------------------------------------------------

/**
 * Extract additionalContext from a hook result.
 * Handles both the correct hookSpecificOutput.additionalContext format
 * and the legacy bare systemMessage format.
 *
 * Issue #682: Deduplicated from 5 dispatchers into shared utility.
 */
export function extractContext(result: HookResult): string | null {
  // Standard format: hookSpecificOutput.additionalContext
  if (result.hookSpecificOutput?.additionalContext) {
    return result.hookSpecificOutput.additionalContext as string;
  }

  // Legacy format: bare systemMessage (antipattern-detector bug)
  if (result.systemMessage && typeof result.systemMessage === 'string') {
    return result.systemMessage;
  }

  return null;
}

// -----------------------------------------------------------------------------
// Token Estimation (pure math)
// -----------------------------------------------------------------------------

/**
 * Content-aware token estimation (~80% accuracy without external tokenizer).
 * Code-heavy content averages ~2.8 chars/token; prose ~3.5 chars/token.
 */
export function estimateTokenCount(content: string): number {
  if (!content) return 0;
  const codeIndicators = (content.match(/[{};()=><]/g) || []).length;
  const codeRatio = codeIndicators / content.length;
  const charsPerToken = codeRatio > 0.03 ? 2.8 : 3.5;
  return Math.ceil(content.length / charsPerToken);
}

// -----------------------------------------------------------------------------
// Budgeted Output
// -----------------------------------------------------------------------------

/**
 * Output prompt context with token budget awareness.
 * Checks if the category is over budget before injecting.
 * Falls back to silent success when budget exhausted.
 *
 * Accepts budget checker and tracker as parameters to stay pure.
 * If not provided, falls back to unchecked injection.
 *
 * Note: budget exhaustion is a normal code path, not an error --
 * no logging is performed here to keep the function side-effect-free.
 */
export function outputPromptContextBudgeted(
  ctx: string,
  hookName: string,
  category: string,
  budgetChecker?: { isOverBudget: (cat: string) => boolean },
  tokenTracker?: { trackTokenUsage: (hook: string, cat: string, tokens: number) => void },
): HookResult {
  const tokens = estimateTokenCount(ctx);

  if (budgetChecker?.isOverBudget(category)) {
    return outputSilentSuccess();
  }

  if (tokenTracker) {
    tokenTracker.trackTokenUsage(hookName, category, tokens);
  }

  return outputPromptContext(ctx);
}

// -----------------------------------------------------------------------------
// Text / String Utilities (zero dependencies)
// -----------------------------------------------------------------------------

/**
 * Normalize line endings from CRLF to LF for cross-platform compatibility.
 * Windows uses \r\n (CRLF) while Unix uses \n (LF).
 * This is critical for parsing YAML frontmatter where we match '---' exactly.
 */
export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n/g, '\n');
}

/**
 * Normalize command: remove line continuations and collapse whitespace
 * Prevents bypassing detection with backslash-newline tricks (CC 2.1.6 fix)
 *
 * @deprecated Use normalizeSingle() from normalize-command.ts instead -- it also
 * expands hex/octal escapes and strips quotes, which is strictly better.
 * Kept only for backward compatibility with external consumers.
 */
export function normalizeCommand(command: string): string {
  return command
    .replace(/\\\s*[\r\n]+/g, ' ') // Remove line continuations
    .replace(/\n/g, ' ') // Replace newlines with spaces
    .replace(/\s+/g, ' ') // Collapse whitespace
    .trim();
}

/**
 * Escape string for use in regex
 */
export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * FNV-1a 32-bit hash -- fast, non-cryptographic hash for delta detection.
 * Used to skip writing rules files when content hasn't changed.
 */
export function fnv1aHash(str: string): string {
  let hash = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193); // FNV prime
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// -----------------------------------------------------------------------------
// ReDoS-Safe String Matching
// -----------------------------------------------------------------------------

/**
 * Check if any single line contains all specified substrings (ReDoS-safe O(n)).
 * Use instead of polynomial regexes like /A.*B.*C/.test(content).
 */
export function lineContainsAll(content: string, ...terms: string[]): boolean {
  return content.split('\n').some(line => terms.every(t => line.includes(t)));
}

/**
 * Check if any single line contains all specified substrings (case-insensitive, ReDoS-safe O(n)).
 */
export function lineContainsAllCI(content: string, ...terms: string[]): boolean {
  return content.split('\n').some(line => {
    const lower = line.toLowerCase();
    return terms.every(t => lower.includes(t.toLowerCase()));
  });
}

// -----------------------------------------------------------------------------
// Input Helpers (pure)
// -----------------------------------------------------------------------------

/**
 * Get field from hook input using optional chaining
 */
export function getField<T>(input: HookInput, path: string): T | undefined {
  const parts = path.replace(/^\./, '').split('.');
  let value: unknown = input;

  for (const part of parts) {
    if (value === null || value === undefined) return undefined;
    value = (value as Record<string, unknown>)[part];
  }

  return value as T;
}
