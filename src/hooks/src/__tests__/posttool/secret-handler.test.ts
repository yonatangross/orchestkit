import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HookInput } from '../../types.js';

vi.mock('../../lib/analytics-buffer.js', () => ({ bufferWrite: vi.fn() }));

import { secretHandler } from '../../posttool/secret-handler.js';

// Joined at run time so this file holds no secret shaped literal.
const KEY = ['ghp', 'a'.repeat(36)].join('_');
const PEM = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');

const run = (tool_response: unknown) =>
  secretHandler({ tool_name: 'Bash', tool_input: {}, tool_response, session_id: 's' } as unknown as HookInput).hookSpecificOutput;

describe('secret masker', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('masks by default and keeps the output shape', () => {
    const out = run({ stdout: `token ${KEY}`, stderr: '', interrupted: false, isImage: false });
    expect(out?.updatedToolOutput).toEqual({ stdout: 'token [REDACTED:github-token]', stderr: '', interrupted: false, isImage: false });
  });

  it('masks nested strings and a private key body', () => {
    const out = run({ type: 'text', file: { content: `${PEM}\n${'Q'.repeat(64)}\n-----END RSA PRIVATE KEY-----`, numLines: 3 } });
    expect(out?.updatedToolOutput).toEqual({ type: 'text', file: { content: '[REDACTED:private-key]', numLines: 3 } });
  });

  it('leaves source that only names the header, and clean output, alone', () => {
    expect(run({ stdout: `const header = "${PEM}";`, stderr: '' })).toBeUndefined();
    expect(run({ stdout: 'all good', stderr: '' })).toBeUndefined();
  });

  it.each(['OFF', 'AUDIT'])('changes nothing when ORK_SECRET_HOOK=%s', (mode) => {
    vi.stubEnv('ORK_SECRET_HOOK', mode);
    expect(run({ stdout: KEY })).toBeUndefined();
  });
});
