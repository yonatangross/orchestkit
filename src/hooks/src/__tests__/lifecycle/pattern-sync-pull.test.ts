/**
 * Unit tests for lifecycle/pattern-sync-pull
 *
 * The global merge branch (~/.claude/global-patterns.json into the project
 * file) was removed in the lean cut: its only writer, pattern-sync-push, is
 * gone. The hook now only refreshes the distilled learned-patterns cache.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HookInput } from '../../types.js';

const distill = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../../lib/learned-patterns-cache.js', () => ({
  distillLearnedPatterns: () => distill.fn(),
}));

import { patternSyncPull } from '../../lifecycle/pattern-sync-pull.js';
import { createTestContext } from '../fixtures/test-context.js';

const input = { hook_event: 'SessionStart', tool_name: '', session_id: 's', tool_input: {} } as unknown as HookInput;
let saved: string | undefined;

beforeEach(() => {
  distill.fn.mockReset().mockReturnValue(true);
  saved = process.env.ORCHESTKIT_SKIP_SLOW_HOOKS;
  delete process.env.ORCHESTKIT_SKIP_SLOW_HOOKS;
});

afterEach(() => {
  if (saved === undefined) delete process.env.ORCHESTKIT_SKIP_SLOW_HOOKS;
  else process.env.ORCHESTKIT_SKIP_SLOW_HOOKS = saved;
});

describe('lifecycle/pattern-sync-pull', () => {
  test('distills the learned-patterns cache and stays silent', () => {
    const result = patternSyncPull(input, createTestContext());
    expect(distill.fn).toHaveBeenCalledOnce();
    expect(result.continue).toBe(true);
    expect(result.suppressOutput).toBe(true);
  });

  test('skips everything when ORCHESTKIT_SKIP_SLOW_HOOKS=1', () => {
    process.env.ORCHESTKIT_SKIP_SLOW_HOOKS = '1';
    const result = patternSyncPull(input, createTestContext());
    expect(distill.fn).not.toHaveBeenCalled();
    expect(result.continue).toBe(true);
  });

  test('never fails SessionStart when distilling throws', () => {
    distill.fn.mockImplementation(() => {
      throw new Error('disk');
    });
    expect(() => patternSyncPull(input, createTestContext())).not.toThrow();
  });
});
