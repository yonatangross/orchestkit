/**
 * notification/notify: the merge of notification/desktop and notification/sound.
 *
 * The parts keep their own tests (desktop.test.ts, sound.test.ts,
 * desktop-spawn.test.ts). These tests pin the combination: what the two
 * separate hooks returned one after the other is now one terminalSequence.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HookInput } from '../../types.js';

vi.mock('../../lib/common.js', async () => {
  const actual = await vi.importActual<typeof import('../../lib/common.js')>('../../lib/common.js');
  return { ...actual, getProjectDir: vi.fn(() => '/test/my-repo') };
});

import { notify } from '../../notification/notify.js';
import { desktopNotification } from '../../notification/desktop.js';
import { soundNotification } from '../../notification/sound.js';
import { createTestContext } from '../fixtures/test-context.js';

function input(notificationType: string, message = 'Claude needs your permission to run a tool'): HookInput {
  return {
    hook_event: 'Notification',
    tool_name: '',
    session_id: 'notify-test',
    tool_input: {},
    notification_type: notificationType,
    message,
  } as unknown as HookInput;
}

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ['ORK_NO_NOTIFY', 'ORK_NOTIFY_OSASCRIPT']) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('notification/notify', () => {
  test('a permission prompt returns the banner then the bell in one terminalSequence', async () => {
    const ctx = createTestContext();
    const banner = (await desktopNotification(input('permission_prompt'), ctx)).terminalSequence;
    const bell = soundNotification(input('permission_prompt'), ctx).terminalSequence;
    expect(banner).toContain(']777;notify;');
    expect(bell).toBe('\u0007');

    const result = await notify(input('permission_prompt'), ctx);

    expect(result.continue).toBe(true);
    expect(result.terminalSequence).toBe(`${banner}${bell}`);
  });

  test('agent_completed rings the bell only (no banner, as before)', async () => {
    const result = await notify(input('agent_completed'), createTestContext());
    expect(result.terminalSequence).toBe('\u0007');
  });

  test('an unknown notification type stays silent', async () => {
    const result = await notify(input('something_else'), createTestContext());
    expect(result.terminalSequence).toBeUndefined();
    expect(result.suppressOutput).toBe(true);
  });

  test('ORK_NO_NOTIFY=1 silences both parts', async () => {
    process.env.ORK_NO_NOTIFY = '1';
    const result = await notify(input('permission_prompt'), createTestContext());
    expect(result.terminalSequence).toBeUndefined();
  });
});
