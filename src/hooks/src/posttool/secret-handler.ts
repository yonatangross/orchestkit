/**
 * Secret masker, PostToolUse on Read, Bash, Grep and Glob.
 *
 * Replaces known secret formats with [REDACTED:name] before the model reads
 * the output. It keeps the tool's output shape and changes only the strings:
 * Claude Code drops a replacement whose shape differs. It never blocks.
 * ORK_SECRET_HOOK=OFF turns it off; AUDIT only logs.
 */

import { join } from 'node:path';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputSilentSuccess } from '../lib/common.js';
import { bufferWrite } from '../lib/analytics-buffer.js';
import { NOOP_CTX } from '../lib/context.js';
import { safeProjectDir } from '../lib/paths.js';
import { MASKER_SECRET_PATTERNS, maskSpans, secretSpans } from '../lib/secret-patterns.js';

export function maskSecrets(value: unknown, hits: Map<string, number>): unknown {
  if (typeof value === 'string') {
    // Every match on the original text, masked as one union (lib/secret-patterns.ts).
    const spans = secretSpans(value, MASKER_SECRET_PATTERNS);
    for (const { name } of spans) hits.set(name, (hits.get(name) ?? 0) + 1);
    return maskSpans(value, spans, (name) => `[REDACTED:${name}]`);
  }
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, hits));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskSecrets(v, hits)]));
  }
  return value;
}

export function secretHandler(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  const mode = (process.env.ORK_SECRET_HOOK ?? '').toUpperCase();
  if (mode === 'OFF') return outputSilentSuccess();

  const hits = new Map<string, number>();
  const masked = maskSecrets(input.tool_response, hits);
  if (hits.size === 0) return outputSilentSuccess();

  // Names and counts only, never the matched text.
  bufferWrite(
    join(safeProjectDir(), '.claude', 'state', 'secret-audit.jsonl'),
    `${JSON.stringify({ timestamp: new Date().toISOString(), tool: input.tool_name, mode: mode || 'REDACT', hits: Object.fromEntries(hits) })}\n`,
  );
  ctx.log('secret-handler', `${input.tool_name}: ${[...hits.keys()].join(',')}`, 'warn');
  if (mode === 'AUDIT') return outputSilentSuccess();

  return {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: masked },
  };
}
