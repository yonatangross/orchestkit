/**
 * Regression coverage for UserPromptSubmit consolidation (#4847).
 *
 * The dispatcher must run the goal tracker on every prompt. The deferred
 * worktree advisory consumer was removed in the lean cut: nothing wrote advisories.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../../prompt/cache-break-detector.js', () => ({
  cacheBreakDetector: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../prompt/handoff-injector.js', () => ({
  handoffInjector: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../prompt/executor-route-nudge.js', () => ({
  executorRouteNudge: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../prompt/visual-style-nudge.js', () => ({
  visualStyleNudge: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../prompt/multi-step-task-nudge.js', () => ({
  multiStepTaskNudge: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../lib/session-identity-state.js', () => ({
  manageSessionIdentity: () => null,
  resolveTranscriptPath: () => null,
}));

import { unifiedPromptDispatcher, registeredHookNames } from '../../prompt/unified-dispatcher.js';
import { MAX_PROMPT_LENGTH } from '../../lib/prompt-guards.js';
import type { HookInput } from '../../types.js';
import { createTestContext } from '../fixtures/test-context.js';

let projectDir: string;
const savedEnv: Record<string, string | undefined> = {};

function input(prompt: string, sessionId = 'session-4847'): HookInput {
  return {
    hook_event: 'UserPromptSubmit',
    tool_name: 'UserPromptSubmit',
    session_id: sessionId,
    project_dir: projectDir,
    tool_input: {},
    prompt,
  };
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'prompt-dispatcher-4847-'));
  for (const key of ['CLAUDE_PLUGIN_DATA', 'ORK_SESSION_IDENTITY', 'CLAUDE_EFFORT', 'CLAUDE_MODEL']) {
    savedEnv[key] = process.env[key];
  }
  delete process.env.CLAUDE_PLUGIN_DATA;
  process.env.ORK_SESSION_IDENTITY = '0';
  delete process.env.CLAUDE_EFFORT;
  delete process.env.CLAUDE_MODEL;
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(projectDir, { recursive: true, force: true });
});

describe('prompt/unified-dispatcher consolidation', () => {
  it('registers the goal tracker in-process', () => {
    expect(registeredHookNames()).toContain('goal-tracker');
  });

  function goalRows(): Array<Record<string, unknown>> {
    const raw = readFileSync(join(projectDir, '.claude', 'state', 'goal-history.jsonl'), 'utf8');
    return raw.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  }

  it('records a /goal prompt and never blocks it, brake file or not (#4684)', () => {
    const stateDir = join(projectDir, '.claude', 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, 'goal-budget-tripped.blocked-session.json'),
      JSON.stringify({ session_id: 'blocked-session', prompt_id: 'old', reason: 'turns_cap', turns: 31, cap: 30 }),
    );

    const result = unifiedPromptDispatcher(
      input('/goal continue until green', 'blocked-session'),
      createTestContext({ projectDir, sessionId: 'blocked-session' }),
    );

    expect(result.continue).toBe(true);
    expect(goalRows()).toHaveLength(1);
  });

  it('records the goal run before skipping oversized prompt analysis', () => {
    const prompt = `/goal ${'continue '.repeat(Math.ceil(MAX_PROMPT_LENGTH / 9))}`;
    const result = unifiedPromptDispatcher(
      input(prompt, 'large-goal-session'),
      createTestContext({ projectDir, sessionId: 'large-goal-session' }),
    );

    expect(prompt.length).toBeGreaterThan(MAX_PROMPT_LENGTH);
    expect(result.continue).toBe(true);
    expect(goalRows()[0]?.session_id).toBe('large-goal-session');
  });
});
