/** lib/credential-mask: linear on long inputs, idempotent, and unchanged text means nothing was found. */

import { describe, expect, it } from 'vitest';
import { holdsSecret, maskCredentials } from '../../lib/credential-mask.js';

// Built at run time: a literal key header in a file reads as a real key to the repository's secret scanners.
const KEY_HEADER = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');

describe('lib/credential-mask', () => {
  it.each([
    ['one long identifier', 'a'.repeat(200_000)],
    ['names with no value', 'password:'.repeat(20_000)],
    ['an unterminated quoted value', `password="${'x\\'.repeat(50_000)}`],
    ['many URL slashes', '//a:'.repeat(50_000)],
    ['many colons', 'a:'.repeat(100_000)],
    ['key block openings', KEY_HEADER.repeat(5_000)],
    ['bearer words', 'bearer '.repeat(30_000)],
    // Opus S1 on 9f82d2c3: two adjacent \s* backtracked quadratically, 8 s on 45K spaces, past the hook timeout, and a
    // timed-out hook passes the raw result through.
    ['spaces after authorization', `authorization${' '.repeat(100_000)}x`],
    ['spaces after bearer', `bearer ${' '.repeat(100_000)}`],
    ['spaces after an AWS secret label', `aws_secret${' '.repeat(100_000)}`],
  ])('stays fast on %s', (_name, input) => {
    const start = performance.now();
    maskCredentials(input);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('is unchanged by a second pass', () => {
    const once = maskCredentials('password: hunter2hunter2 postgres://a:bbbbbbbb@h/d "api_key":"fixture-value-000111"');
    expect(maskCredentials(once)).toBe(once);
    expect(holdsSecret(once)).toBe(false);
  });

  it.each(['the password was rotated', '{"next_page_token":"abcdef123456"}', 'secretName: my-vault-entry', 'https://example.com/docs?page=2', 'token_count: 123456'])(
    'leaves %j alone',
    (input) => {
      expect(maskCredentials(input)).toBe(input);
    },
  );
});
