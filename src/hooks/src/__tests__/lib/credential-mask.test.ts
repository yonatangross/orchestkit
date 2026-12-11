/** lib/credential-mask: linear on long inputs, idempotent, and unchanged text means nothing was found. */

import { describe, expect, it } from 'vitest';
import { holdsSecret, maskCredentials, maskResult } from '../../lib/credential-mask.js';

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
    ['spaces after a credential name', `password${' '.repeat(100_000)}`],
    ['newlines after a separator', `password:${'\n'.repeat(100_000)}`],
  ])('stays fast on %s', (_name, input) => {
    const start = performance.now();
    maskCredentials(input);
    // The quadratic patterns these replaced took 8 to 37 seconds; the margin is for a loaded runner.
    expect(performance.now() - start).toBeLessThan(1_500);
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

  // Opus round 2 S3: shapes that still reached the transcript.
  it.each([
    ['a JSON-escaped quoted password', 'password = \\"correct-horse-9\\"', 'correct-horse-9'],
    ['DB_PASS', 'DB_PASS=fixturevalue99', 'fixturevalue99'],
    ['a passphrase', 'passphrase: fixturevalue99', 'fixturevalue99'],
    ['an Azure AccountKey', 'AccountKey=Zml4dHVyZXZhbHVlOTk=;EndpointSuffix=x', 'Zml4dHVyZXZhbHVlOTk'],
    ['an AWS label with spaces', `AWS Secret Access Key: ${'aB3/'.repeat(10)}`, 'aB3/aB3/aB3/'],
    ['a second cookie in one header', 'Cookie: theme=dark; sessionid=fixturevalue99', 'fixturevalue99'],
    ['an encryption key', 'ENCRYPTION_KEY=fixturevalue99', 'fixturevalue99'],
    ['a Google access token', `got ya29.${'a1B2'.repeat(8)}`, 'a1B2a1B2a1B2'],
    ['a Google client secret', `GOCSPX-${'a1B2'.repeat(7)}`, 'a1B2a1B2a1B2'],
    ['a webhook secret', `whsec_${'a1B2'.repeat(8)}`, 'a1B2a1B2a1B2'],
    ['a Shopify token', `shpat_${'a1b2'.repeat(8)}`, 'a1b2a1b2a1b2'],
    ['a token with a suffix inside quotes', `password="ghp_${'a1B2'.repeat(9)} and-more-secret"`, 'and-more-secret'],
  ])('masks %s', (_name, input, value) => {
    expect(maskCredentials(input)).not.toContain(value);
  });

  // S2: the write guard's shapes need a left boundary here, or ordinary names are cut in half.
  it.each([
    'task-implementauthenticationflow',
    'https://x.test/risk-assessmentframeworkoverview2026',
    'desk-reservationcomponentlibrary',
    'item0-abcdefghijklmnopqrstuvwxyz',
    `DISK${'0123456789abcdef'.repeat(2)}`,
  ])('leaves %j alone', (input) => {
    expect(maskCredentials(input)).toBe(input);
  });

  // A structured result is masked by its keys: a number, or a key written with a JSON escape, has no text shape.
  it('masks by key in a structured result', () => {
    const out = maskResult({ structuredContent: { password: 123456789, nested: [{ client_secret: 'ab' }] } });
    expect(out.changed).toBe(true);
    expect(JSON.stringify(out.value)).toBe('{"structuredContent":{"password":"[REDACTED:credential]","nested":[{"client_secret":"[REDACTED:credential]"}]}}');
  });

  it('reads JSON held in a string, so an escaped key is still a key', () => {
    const out = maskResult('{"pass\\u0077ord":"abc"}');
    expect(out.value).toBe('{"password":"[REDACTED:credential]"}');
  });

  // Codex round 3, M3: at a credential key the whole value goes, whatever it looks like.
  it.each([
    ['a type-like string', { password: 'string' }],
    ['a flag-like string', { client_secret: 'true' }],
    ['an array', { api_key: ['first-value', 'second-value'] }],
    ['an object', { token: { value: 'abc' } }],
    ['a number', { password: 123456 }],
  ])('masks %s at a credential key', (_name, input) => {
    const key = Object.keys(input)[0];
    expect(maskResult(input).value).toEqual({ [key]: '[REDACTED:credential]' });
  });

  it.each([{ password: null }, { password: '' }, { password: false }, { token: [] }, { token: {} }])('keeps an empty or boolean value: %j', (input) => {
    expect(maskResult(input).changed).toBe(false);
  });

  // Opus round 3 S1: a header or parameter list names the credential in one field and holds it in another.
  it('masks the value of a name/value pair whose name is a credential', () => {
    const out = maskResult({ headers: [{ name: 'X-Api-Key', value: 'fixturevalue99' }, { name: 'Accept', value: 'text/html' }] });
    expect(out.value).toEqual({ headers: [{ name: 'X-Api-Key', value: '[REDACTED:credential]' }, { name: 'Accept', value: 'text/html' }] });
  });

  // S4: identifiers a tool needs on its next call, and a count, are not credentials.
  it.each(['{"sessionId":"b1f2c3d4e5","next":"navigate"}', 'session_id=b1f2c3d4e5'])('leaves %j alone', (input) => {
    expect(maskCredentials(input)).toBe(input);
    expect(maskResult(input).changed).toBe(false);
  });

  it('masks a quoted digit-only PASS', () => {
    expect(maskCredentials('PASS="12345678"')).toBe('PASS="[REDACTED:credential]"');
  });

  it('masks a whole cookie header line, and keeps what follows it', () => {
    expect(maskCredentials('Set-Cookie: theme=dark; sessionid=fixturevalue99; Path=/\nok')).toBe('Set-Cookie: [REDACTED:credential]\nok');
  });

  it('keeps the digits of a large number when the text rules already cover the credential', () => {
    const out = maskResult('{"id":1234567890123456789,"password":"abc"}');
    expect(out.value).toBe('{"id":1234567890123456789,"password":"[REDACTED:credential]"}');
  });
});
