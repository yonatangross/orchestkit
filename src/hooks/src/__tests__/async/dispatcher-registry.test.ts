/**
 * Dispatcher Registry Wiring Tests
 *
 * Validates that each unified dispatcher has the correct hooks registered.
 * Catches accidental hook removals that would silently disable features.
 *
 * Dead-hook triage (#2561): the legacy posttool/lifecycle/stop/notification
 * unified-dispatchers were deleted (flattened into per-hook async entries in
 * hooks.json), so only the subagent-stop and setup dispatchers remain.
 */

import { describe, it, expect } from 'vitest';

import { registeredHookNames as subagentStopHooks } from '../../subagent-stop/unified-dispatcher.js';

describe('Dispatcher Registry Wiring', () => {
  describe('subagent-stop/unified-dispatcher', () => {
    it('contains exactly the expected hooks', () => {
      // After #897 slimming: 2 hooks (removed context-publisher, agent-memory-store)
      expect(subagentStopHooks()).toEqual([
        'lineage-recorder',
      ]);
    });
  });

  describe('Cross-dispatcher consistency', () => {
    it('total consolidated hook count matches expected', () => {
      const total = subagentStopHooks().length;

      // subagent-stop: 1 (lineage-recorder; feedback-loop runs from hooks.json); the setup dispatcher was removed
      expect(total).toBe(1);
    });
  });
});
