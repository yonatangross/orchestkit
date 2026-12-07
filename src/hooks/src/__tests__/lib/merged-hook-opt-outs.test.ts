/**
 * Opt-outs saved under a former hook id must survive the merge of that hook
 * (notification/desktop + notification/sound into notify, session-finalizer
 * into the SessionEnd dispatcher).
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HookInput } from '../../types.js';

vi.mock('../../lib/common.js', async () => {
  const actual = await vi.importActual<typeof import('../../lib/common.js')>('../../lib/common.js');
  return { ...actual, getProjectDir: vi.fn(() => '/test/my-repo') };
});
vi.mock('../../lifecycle/session-cleanup.js', () => ({ sessionCleanup: vi.fn(() => ({ continue: true })) }));
vi.mock('../../stop/session-heartbeat-finalizer.js', () => ({
  sessionHeartbeatFinalizer: vi.fn(() => ({ continue: true })),
}));
vi.mock('../../lifecycle/session-finalizer.js', () => ({ sessionFinalizer: vi.fn(() => ({ continue: true })) }));

import { notify } from '../../notification/notify.js';
import { desktopNotification } from '../../notification/desktop.js';
import { syncSessionEndDispatcher } from '../../lifecycle/sync-session-end-dispatcher.js';
import { sessionFinalizer } from '../../lifecycle/session-finalizer.js';
import { createTestContext } from '../fixtures/test-context.js';

const prompt = {
  hook_event: 'Notification',
  tool_name: '',
  session_id: 'opt-out-test',
  tool_input: {},
  notification_type: 'permission_prompt',
  message: 'Claude needs your permission to run a tool',
} as unknown as HookInput;

const saved: Record<string, string | undefined> = {};
let home = '';

function disable(...ids: string[]): void {
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', 'hook-overrides.json'), JSON.stringify({ disabled: ids }));
}

beforeEach(() => {
  for (const key of ['HOME', 'ORK_NO_NOTIFY', 'ORK_NOTIFY_OSASCRIPT']) saved[key] = process.env[key];
  delete process.env.ORK_NO_NOTIFY;
  delete process.env.ORK_NOTIFY_OSASCRIPT;
  home = mkdtempSync(join(tmpdir(), 'ork-optout-'));
  process.env.HOME = home;
  vi.mocked(sessionFinalizer).mockClear();
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(home, { recursive: true, force: true });
});

describe('merged hooks honor opt-outs saved under former ids', () => {
  test('with no overrides file both notification parts run', async () => {
    const result = await notify(prompt, createTestContext());
    expect(result.terminalSequence).toContain(']777;notify;');
    expect(result.terminalSequence?.endsWith('\u0007')).toBe(true);
  });

  test('disabling notification/sound keeps the banner and drops the bell', async () => {
    disable('notification/sound');
    const banner = (await desktopNotification(prompt, createTestContext())).terminalSequence;
    const result = await notify(prompt, createTestContext());
    expect(banner).toContain(']777;notify;');
    expect(result.terminalSequence).toBe(banner);
  });

  test('disabling both former ids returns no terminal sequence', async () => {
    disable('notification/desktop', 'notification/sound');
    const result = await notify(prompt, createTestContext());
    expect(result.terminalSequence).toBeUndefined();
  });

  test('the SessionEnd finalizer runs by default', () => {
    syncSessionEndDispatcher(prompt, createTestContext());
    expect(sessionFinalizer).toHaveBeenCalledOnce();
  });

  test('disabling lifecycle/session-finalizer skips only that member', () => {
    disable('lifecycle/session-finalizer');
    syncSessionEndDispatcher(prompt, createTestContext());
    expect(sessionFinalizer).not.toHaveBeenCalled();
  });
});
