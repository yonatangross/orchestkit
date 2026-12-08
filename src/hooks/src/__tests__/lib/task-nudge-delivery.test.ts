/**
 * A task-tracking nudge is spent only when its text actually leaves a
 * dispatcher (HOLD on PR 5349 at e6698598). These tests run the real prompt
 * dispatcher in process, with its sibling hooks stubbed.
 *
 * Only the cases that need a hook interleaved inside one process stay here: a
 * lost claim, a task recorded between the two checks, and the prompt token
 * budget dropping a nudge. A spawned process cannot be interleaved or fed an
 * oversized sibling. Every other case (the Agent dispatcher, delivery once,
 * explicit asks, unwritable marker, no session id, a session with a task) is
 * driven through the real runner with nothing mocked in
 * integration/task-nudge-delivery-spawn.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HookInput, HookResult } from '../../types.js';

const stubs = vi.hoisted(() => ({
  executor: { continue: true, suppressOutput: true } as Record<string, unknown>,
  // Runs right after the prompt hook checked the gate, before the dispatcher claims.
  afterPromptCheck: (() => undefined) as () => void,
}));
const silent = () => ({ continue: true, suppressOutput: true });

vi.mock('../../prompt/multi-step-task-nudge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../prompt/multi-step-task-nudge.js')>();
  return {
    ...actual,
    multiStepTaskNudge: (...args: Parameters<typeof actual.multiStepTaskNudge>) => {
      const result = actual.multiStepTaskNudge(...args);
      stubs.afterPromptCheck();
      return result;
    },
  };
});

vi.mock('../../prompt/cache-break-detector.js', () => ({
  cacheBreakDetector: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../prompt/handoff-injector.js', () => ({
  handoffInjector: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../prompt/executor-route-nudge.js', () => ({
  executorRouteNudge: () => stubs.executor,
}));
vi.mock('../../prompt/visual-style-nudge.js', () => ({
  visualStyleNudge: () => ({ continue: true, suppressOutput: true }),
}));
vi.mock('../../lib/session-identity-state.js', () => ({
  manageSessionIdentity: () => null,
  resolveTranscriptPath: () => null,
}));

import { unifiedPromptDispatcher } from '../../prompt/unified-dispatcher.js';
import { getSessionStorageDir } from '../../lib/paths.js';
import { claimTaskNudge } from '../../lib/task-nudge-gate.js';

const QUALIFYING = 'Fix the docs counts, add a drift gate, then rebuild the plugins and verify CI passes';
const EXPLICIT = 'Please keep a todo list for this session while we work through the release';

let data: string;
let projectDir: string;
let sid: string;
let n = 0;

beforeEach(() => {
  n += 1;
  sid = `delivery-${n}`;
  data = mkdtempSync(join(tmpdir(), 'nudge-delivery-'));
  projectDir = mkdtempSync(join(tmpdir(), 'nudge-delivery-proj-'));
  vi.stubEnv('CLAUDE_PLUGIN_DATA', data);
  vi.stubEnv('ORK_SESSION_IDENTITY', '0');
  vi.stubEnv('CLAUDE_EFFORT', undefined);
  vi.stubEnv('CLAUDE_MODEL', undefined);
  stubs.executor = silent();
  stubs.afterPromptCheck = () => undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(data, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

const contextOf = (r: HookResult): string =>
  (r.hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext ?? '';
const marker = (id = sid) => join(getSessionStorageDir(), `${id}-task-nudge.sent`);

function promptInput(prompt: string, sessionId: string | undefined = sid): HookInput {
  return {
    hook_event: 'UserPromptSubmit',
    tool_name: 'UserPromptSubmit',
    session_id: sessionId,
    project_dir: projectDir,
    tool_input: {},
    prompt,
  } as unknown as HookInput;
}

describe('the prompt dispatcher spends the nudge only on delivery (cases that need interleaving)', () => {
  it('a nudge dropped by the turn budget stays unspent and is sent on a later prompt', () => {
    vi.stubEnv('CLAUDE_EFFORT', 'low');
    stubs.executor = {
      continue: true,
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: `[budget filler] ${'alpha '.repeat(105)}`,
      },
    };
    const crowded = unifiedPromptDispatcher(promptInput(QUALIFYING));
    expect(contextOf(crowded)).toContain('[budget filler]');
    expect(contextOf(crowded)).not.toContain('[task-nudge]');
    expect(existsSync(marker())).toBe(false);

    stubs.executor = silent();
    expect(contextOf(unifiedPromptDispatcher(promptInput(QUALIFYING)))).toContain('[task-nudge]');
    expect(existsSync(marker())).toBe(true);
  });

  it('losing the claim to another hook drops only the reminder and keeps other context', () => {
    stubs.executor = {
      continue: true,
      suppressOutput: true,
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '[other context] keep me' },
    };
    stubs.afterPromptCheck = () => {
      expect(claimTaskNudge(sid, projectDir)).toBe(true);
    };
    const context = contextOf(unifiedPromptDispatcher(promptInput(QUALIFYING)));
    expect(context).toContain('[other context]');
    expect(context).not.toContain('[task-nudge]');
  });

  it('a first task recorded between the checks removes a stale explicit reminder', () => {
    stubs.executor = {
      continue: true,
      suppressOutput: true,
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '[other context] keep me' },
    };
    stubs.afterPromptCheck = () => {
      const logDir = join(projectDir, '.claude', 'logs');
      mkdirSync(logDir, { recursive: true });
      writeFileSync(
        join(logDir, 'task-creations.jsonl'),
        `${JSON.stringify({ event: 'task_created', session_id: sid })}\n`,
      );
    };
    const context = contextOf(unifiedPromptDispatcher(promptInput(EXPLICIT)));
    expect(context).toContain('[other context]');
    expect(context).not.toContain('[task-nudge]');
  });
});
