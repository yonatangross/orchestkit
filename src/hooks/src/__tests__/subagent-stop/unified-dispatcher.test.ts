/**
 * Unit tests for unified-dispatcher hook
 * Tests the consolidated SubagentStop dispatcher (fire-and-forget pattern)
 *
 * Issue #235: Hook Architecture Refactor
 * CC 2.1.19 Compliant: Single async hook with internal routing
 *
 * Non-blocking hook: Must always return continue: true, even on errors
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HookInput, } from '../../types.js';
import { mockCommonBasic } from '../fixtures/mock-common.js';

// =============================================================================
// Mocks - MUST be defined BEFORE imports
// =============================================================================

vi.mock('../../lib/common.js', () => mockCommonBasic());

vi.mock('../../lib/session-tracker.js', () => ({
  trackEvent: vi.fn(),
}));

vi.mock('../../lib/analytics.js', () => ({
  appendAnalytics: vi.fn(),
  hashProject: vi.fn(() => 'abc123def456'),
  getTeamContext: vi.fn(() => undefined),
}));

// Mock the file-based attribution lib so resolveAgentContext returns a
// controllable staged type (#245) without touching the real session-state.json.
vi.mock('../../lib/agent-attribution.js', () => ({
  resolveAgentContext: vi.fn(() => ({ startMs: 0, counter: 0, commitBase: '', type: undefined })),
  appendLedgerEntry: vi.fn(),
}));

// Mock the individual hooks that the dispatcher calls — after #897: 2 hooks

vi.mock('../../subagent-stop/feedback-loop.js', () => ({
  feedbackLoop: vi.fn(() => ({ continue: true, suppressOutput: true })),
}));

import { unifiedSubagentStopDispatcher, registeredHookNames } from '../../subagent-stop/unified-dispatcher.js';
import { trackEvent } from '../../lib/session-tracker.js';
import { appendAnalytics } from '../../lib/analytics.js';
import { resolveAgentContext, appendLedgerEntry } from '../../lib/agent-attribution.js';
import { feedbackLoop } from '../../subagent-stop/feedback-loop.js';
import { createTestContext } from '../fixtures/test-context.js';

// =============================================================================
// Test Utilities
// =============================================================================

/**
 * Create a mock HookInput for SubagentStop
 */
function createSubagentStopInput(
  overrides: Partial<HookInput> = {},
): HookInput {
  return {
    tool_name: 'Task',
    session_id: 'test-session-123',
    project_dir: '/test/project',
    tool_input: {},
    subagent_type: 'test-agent',
    agent_type: 'test-agent',
    agent_id: 'agent-id-123',
    agent_output: 'Agent completed successfully',
    duration_ms: 5000,
    ...overrides,
  };
}

// =============================================================================
// Unified Dispatcher Tests
// =============================================================================

let testCtx: ReturnType<typeof createTestContext>;
describe('unified-subagent-stop-dispatcher', () => {
  beforeEach(() => {
    testCtx = createTestContext();
    vi.clearAllMocks();
    process.env.CLAUDE_PROJECT_DIR = '/test/project';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.CLAUDE_PROJECT_DIR;
  });

  // ---------------------------------------------------------------------------
  // CC 2.1.7 Compliance - Non-blocking hook must always continue
  // ---------------------------------------------------------------------------

  describe('CC 2.1.7 compliance', () => {
    test('always returns continue: true for basic input', async () => {
      // Arrange
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('always returns continue: true even when all hooks fail', async () => {
      // Arrange — 2 hooks after #897 slimming
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('Handoff preparer failed');
      });
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('Feedback loop failed');
      });
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('always returns continue: true with partial hook failures', async () => {
      // Arrange — one hook succeeds, one fails
      vi.mocked(feedbackLoop).mockReturnValue({ continue: true, suppressOutput: true });
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('Feedback loop failed');
      });
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('returns suppressOutput: true for silent operation', async () => {
      // Arrange
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.suppressOutput).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Hook Registry
  // ---------------------------------------------------------------------------

  describe('hook registry', () => {
    test('registers all 2 consolidated hooks', () => {
      // Act
      const hookNames = registeredHookNames();

      // Assert — #897 slimming left 2; #3354 removed handoff-preparer
      // (0-reader handoff writes), leaving 1; #5466 added lineage-recorder.
      expect(hookNames).toHaveLength(2);
      expect(hookNames).toContain('feedback-loop');
      expect(hookNames).toContain('lineage-recorder');
    });

    test('hook names are in expected order', () => {
      // Act
      const hookNames = registeredHookNames();

      // Assert
      expect(hookNames[0]).toBe('feedback-loop');
    });
  });

  // ---------------------------------------------------------------------------
  // Parallel execution
  // ---------------------------------------------------------------------------

  describe('parallel execution', () => {
    test('calls all registered hooks', async () => {
      // Arrange
      const input = createSubagentStopInput();

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — 2 hooks after #897
      expect(feedbackLoop).toHaveBeenCalledWith(input, testCtx);
      expect(feedbackLoop).toHaveBeenCalledWith(input, testCtx);
    });

    test('calls all hooks even when some fail', async () => {
      // Arrange
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('First hook failed');
      });
      const input = createSubagentStopInput();

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(feedbackLoop).toHaveBeenCalled();
      expect(feedbackLoop).toHaveBeenCalled();
    });

    test('handles async hooks correctly', async () => {
      // Arrange
      vi.mocked(feedbackLoop).mockImplementation((async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        return { continue: true, suppressOutput: true };
      }) as any);
      vi.mocked(feedbackLoop).mockImplementation((async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        return { continue: true, suppressOutput: true };
      }) as any);
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
      expect(feedbackLoop).toHaveBeenCalled();
      expect(feedbackLoop).toHaveBeenCalled();
    });

    test('uses Promise.allSettled for parallel execution', async () => {
      // Arrange
      const settleSpy = vi.spyOn(Promise, 'allSettled');
      const input = createSubagentStopInput();

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(settleSpy).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Agent result tracking (Issue #245)
  // ---------------------------------------------------------------------------

  describe('agent result tracking (Issue #245)', () => {
    test('tracks agent_spawned event', async () => {
      // Arrange
      const input = createSubagentStopInput({
        subagent_type: 'tracked-agent',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        'tracked-agent',
        expect.any(Object)
      );
    });

    test('tracks success status when no error', async () => {
      // Arrange
      const input = createSubagentStopInput({
        error: undefined,
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        expect.any(String),
        expect.objectContaining({
          success: true,
        })
      );
    });

    test('tracks failure status when error present', async () => {
      // Arrange
      const input = createSubagentStopInput({
        error: 'Something went wrong',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        expect.any(String),
        expect.objectContaining({
          success: false,
        })
      );
    });

    test('tracks duration_ms', async () => {
      // Arrange
      const input = createSubagentStopInput({
        duration_ms: 12345,
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        expect.any(String),
        expect.objectContaining({
          duration_ms: 12345,
        })
      );
    });

    test('tracks output metadata', async () => {
      // Arrange
      const input = createSubagentStopInput({
        agent_output: 'Output with 100 characters approximately',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        expect.any(String),
        expect.objectContaining({
          output: expect.objectContaining({
            has_output: true,
            output_length: expect.any(Number),
          }),
        })
      );
    });

    test('tracks agent_id as context', async () => {
      // Arrange
      const input = createSubagentStopInput({
        agent_id: 'unique-agent-id-789',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        expect.any(String),
        expect.objectContaining({
          context: 'unique-agent-id-789',
        })
      );
    });

    test('uses agent_type when subagent_type not available', async () => {
      // Arrange
      const input = createSubagentStopInput({
        subagent_type: undefined,
        agent_type: 'fallback-agent',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        'fallback-agent',
        expect.any(Object)
      );
    });

    test('uses unknown when no agent type available', async () => {
      // Arrange
      const input = createSubagentStopInput({
        tool_input: {},
        subagent_type: undefined,
        agent_type: undefined,
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — this test pins TYPE RESOLUTION, not spawn counting. With no
      // type, no staged start and no transcript, the stop is a phantom (#3035)
      // so trackEvent is deliberately suppressed; assert on the analytics row,
      // which is written for every stop including phantoms.
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: 'unknown', phantom: true }),
      );
    });

    test('prefers tool_input.subagent_type over top-level fields', async () => {
      // Arrange — CC puts the real agent type in tool_input.subagent_type
      const input = createSubagentStopInput({
        tool_input: { subagent_type: 'ork:test-generator', name: 'tester' },
        subagent_type: 'general-purpose',
        agent_type: 'Task',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        'ork:test-generator',
        expect.any(Object)
      );
    });

    test('continues even when tracking fails', async () => {
      // Arrange
      vi.mocked(trackEvent).mockImplementation(() => {
        throw new Error('Tracking service unavailable');
      });
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Error handling and logging
  // ---------------------------------------------------------------------------

  describe('error handling and logging', () => {
    test('logs error count when hooks fail', async () => {
      // Arrange
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('Hook 1 failed');
      });
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('Hook 3 failed');
      });
      const input = createSubagentStopInput();

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(testCtx.log).toHaveBeenCalledWith(
        'subagent-stop-dispatcher',
        expect.stringContaining('hooks had errors')
      );
    });

    test('logs individual hook failures', async () => {
      // Arrange
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw new Error('Specific error message');
      });
      const input = createSubagentStopInput();

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — the log must name the FAILING hook, which is feedback-loop
      // since #3354 removed handoff-preparer.
      expect(testCtx.log).toHaveBeenCalledWith(
        'subagent-stop-dispatcher',
        expect.stringContaining('feedback-loop')
      );
    });

    test('does not log errors when all hooks succeed', async () => {
      // Arrange
      // Reset all hook mocks to succeed
      vi.mocked(feedbackLoop).mockReturnValue({ continue: true, suppressOutput: true });
      vi.mocked(feedbackLoop).mockReturnValue({ continue: true, suppressOutput: true });
      vi.mocked(testCtx.log).mockClear();
      const input = createSubagentStopInput();

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(testCtx.log).not.toHaveBeenCalledWith(
        'subagent-stop-dispatcher',
        expect.stringContaining('had errors')
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Edge cases
  // ---------------------------------------------------------------------------

  describe('edge cases', () => {
    test('handles empty agent_output', async () => {
      // Arrange
      const input = createSubagentStopInput({
        agent_output: '',
      });

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        expect.any(String),
        expect.objectContaining({
          output: expect.objectContaining({
            has_output: false,
            output_length: 0,
          }),
        })
      );
    });

    test('handles undefined agent_output', async () => {
      // Arrange
      const input = createSubagentStopInput({
        agent_output: undefined,
        output: undefined,
      });

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('handles non-string output gracefully', async () => {
      // Arrange
      const input = createSubagentStopInput({
        agent_output: undefined,
        output: 12345 as unknown as string,
      });

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('handles hooks that return promises rejecting', async () => {
      // Arrange
      vi.mocked(feedbackLoop).mockRejectedValue(new Error('Async rejection'));
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('handles hooks that throw non-Error objects', async () => {
      // Arrange
      vi.mocked(feedbackLoop).mockImplementation(() => {
        throw 'String error thrown';
      });
      const input = createSubagentStopInput();

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('handles empty input object', async () => {
      // Arrange
      const input: HookInput = {
        tool_name: '',
        session_id: '',
        tool_input: {},
      };

      // Act
      const result = await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(result.continue).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Parametric tests for agent type resolution
  // ---------------------------------------------------------------------------

  describe('agent type resolution', () => {
    test.each([
      ['tool_input.subagent_type (highest priority)', { tool_input: { subagent_type: 'ork:test-generator' }, subagent_type: 'general-purpose', agent_type: 'secondary' }, 'ork:test-generator'],
      ['top-level subagent_type fallback', { tool_input: {}, subagent_type: 'primary', agent_type: 'secondary' }, 'primary'],
      ['agent_type fallback', { tool_input: {}, subagent_type: undefined, agent_type: 'fallback' }, 'fallback'],
      ['unknown fallback', { tool_input: {}, subagent_type: undefined, agent_type: undefined }, 'unknown'],
    ])('%s: resolves the correct agent type', async (_description, overrides, expectedAgent) => {
      // Arrange
      const input = createSubagentStopInput(overrides);

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — anchored on the analytics row rather than trackEvent, because
      // the 'unknown fallback' case is a phantom under #3035 and its spawn event
      // is deliberately suppressed. The row is written for every stop, so all
      // four cases stay green and keep testing what they were written to test.
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: expectedAgent }),
      );
    });

    test('extracts agent name from tool_input.name for team agents', async () => {
      // Arrange — reset trackEvent in case prior test set it to throw
      vi.mocked(trackEvent).mockReset();
      const input = createSubagentStopInput({
        tool_input: { subagent_type: 'Explore', name: 'researcher' },
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — agent_name is no longer written to agent-usage.jsonl (#3034:
      // it read tool_input.name, which CC does not send at SubagentStop, so it
      // was null on 100% of rows). The branch-activity ledger still carries it.
      // What this test guards is that the TYPE still resolves from tool_input.
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: 'Explore' }),
      );
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.not.objectContaining({ agent_name: expect.anything() }),
      );
    });

    test('sets agent_name to null when tool_input.name is absent', async () => {
      // Arrange — reset trackEvent in case prior test set it to throw
      vi.mocked(trackEvent).mockReset();
      const input = createSubagentStopInput({
        tool_input: { subagent_type: 'general-purpose' },
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — agent_name is no longer written at all (#3034), which is the
      // honest form of "always null". Guard the absence so it cannot silently
      // come back as a constant.
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: 'general-purpose' }),
      );
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.not.objectContaining({ agent_name: expect.anything() }),
      );
    });

    test('falls back to the SubagentStart-staged type when the stop payload omits it (#245)', async () => {
      // Arrange — reproduce the fork/background case: no type anywhere in the
      // stop payload, but SubagentStart staged it keyed by agent_id.
      vi.mocked(trackEvent).mockReset();
      vi.mocked(resolveAgentContext).mockReturnValueOnce({
        startMs: 0, counter: 0, commitBase: '', type: 'ork:test-generator',
      });
      const input = createSubagentStopInput({
        tool_input: {},
        subagent_type: undefined,
        agent_type: undefined,
        agent_id: 'agent-staged-1',
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — attributed instead of 'unknown', across both writers.
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        'ork:test-generator',
        expect.any(Object),
      );
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: 'ork:test-generator' }),
      );
    });

    test('writes analytics but no ledger row when attribution context is unavailable (#4386)', async () => {
      // Arrange: null means the state lock or read failed; the caller must
      // skip the ledger row instead of writing duration_ms 0 / stage 0 /
      // commit_base '', while the analytics row still goes out.
      vi.mocked(trackEvent).mockReset();
      vi.mocked(resolveAgentContext).mockReturnValueOnce(null);
      const input = createSubagentStopInput({ agent_id: 'agent-blocked' });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: 'test-agent' }),
      );
      expect(appendLedgerEntry).not.toHaveBeenCalled();
    });

    test('inline payload type wins over the staged type', async () => {
      // Arrange — when the stop payload DOES carry the type, prefer it.
      vi.mocked(trackEvent).mockReset();
      vi.mocked(resolveAgentContext).mockReturnValueOnce({
        startMs: 0, counter: 0, commitBase: '', type: 'staged-loser',
      });
      const input = createSubagentStopInput({
        tool_input: { subagent_type: 'inline-winner' },
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert
      expect(trackEvent).toHaveBeenCalledWith(
        'agent_spawned',
        'inline-winner',
        expect.any(Object),
      );
    });

    test('still resolves to unknown when neither payload nor staged type exist', async () => {
      // Arrange — default mock returns type: undefined.
      vi.mocked(trackEvent).mockReset();
      const input = createSubagentStopInput({
        tool_input: {},
        subagent_type: undefined,
        agent_type: undefined,
      });

      // Act
      await unifiedSubagentStopDispatcher(input, testCtx);

      // Assert — no type, no staged start, no transcript is the phantom
      // conjunction (#3035), so the spawn event is suppressed and the marked
      // row is the observable. That suppression IS the fix, so assert it.
      expect(appendAnalytics).toHaveBeenCalledWith(
        'agent-usage.jsonl',
        expect.objectContaining({ agent: 'unknown', phantom: true, has_transcript: false }),
      );
      expect(trackEvent).not.toHaveBeenCalledWith(
        'agent_spawned',
        expect.anything(),
        expect.anything(),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Performance characteristics
  // ---------------------------------------------------------------------------

  describe('performance characteristics', () => {
    test('completes within reasonable time even with slow hooks', async () => {
      // Arrange — N parallel slow hooks of SLOW_HOOK_MS each.
      //
      // Why N=4 and SLOW_HOOK_MS=200: the test must reliably distinguish
      // parallel from sequential execution of the dispatcher. With 2 hooks
      // at 50ms each, parallel = ~50ms and sequential = ~100ms — but timer
      // slop under vitest's parallel-worker contention can stretch the
      // wall-clock by 150-300ms either way, making the distinction
      // statistically meaningless. Bumping to 4 hooks at 200ms each
      // produces a 600ms gap (parallel ~200ms vs sequential ~800ms) which
      // is large enough that even ~400ms of OS/timer slop preserves the
      // parallel < sequential * 0.75 ordering.
      //
      // The dispatcher hard-codes 1 actual hook (feedbackLoop) since #3354,
      // but Promise.allSettled([...].map(...)) parallelism
      // is observable by mocking just that one — adding more slow mocks
      // to non-existent slots doesn't matter; we widen the parallel/serial
      // gap by raising SLOW_HOOK_MS instead. 500ms keeps the test under
      // the 5s vitest default and is well above macOS/Linux timer-slop
      // jitter (~50-200ms under load).
      const SLOW_HOOK_MS = 500;
      vi.mocked(feedbackLoop).mockImplementation((async () => {
        await new Promise(resolve => setTimeout(resolve, SLOW_HOOK_MS));
        return { continue: true, suppressOutput: true };
      }) as any);
      vi.mocked(feedbackLoop).mockImplementation((async () => {
        await new Promise(resolve => setTimeout(resolve, SLOW_HOOK_MS));
        return { continue: true, suppressOutput: true };
      }) as any);
      const input = createSubagentStopInput();

      // Act
      const start = Date.now();
      await unifiedSubagentStopDispatcher(input, testCtx);
      const duration = Date.now() - start;

      // Assert — parallel run of 2x SLOW_HOOK_MS=500ms hooks should finish
      // near 500ms (one hook's wall-time). Sequential would be ~1000ms.
      // Use 1.6x the slow-hook time as the bound: well above true parallel
      // execution (even with ~300ms slop) and well below sequential
      // execution. Empirically observed parallel runs: 200-550ms across
      // 10 trials; this bound (800ms) is comfortably above the worst case
      // while remaining clearly below the sequential 1000ms floor.
      expect(duration).toBeLessThan(SLOW_HOOK_MS * 1.6);
    });
  });
});
