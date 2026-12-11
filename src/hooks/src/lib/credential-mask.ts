/**
 * Credential masking for tool results: one rule set for what is masked in the transcript and for what may never be
 * written to disk (a result is disk-safe only when masking leaves it unchanged, by construction).
 *
 * Token shapes come from the output masker's list (secret-patterns.ts) and from the list the write guard refuses
 * (write-secret-patterns.ts). The rest are credentials with no shape of their own: a value assigned to a credential
 * name, a password in a URL, an Authorization header, a presigned URL's signature.
 */

import { SECRET_PATTERNS } from './secret-patterns.js';
import { WRITE_SECRET_PATTERNS } from './write-secret-patterns.js';

export const CREDENTIAL_MASK = '[REDACTED:credential]';

const SHAPES: readonly RegExp[] = [
  ...SECRET_PATTERNS.map((p) => p.re),
  // The write guard's shapes were written to refuse text, not to rewrite it: without a left boundary `sk-` and `SK…`
  // would cut `task-…` and `DISK…` in half.
  ...WRITE_SECRET_PATTERNS.map((p) => new RegExp(`(?<![A-Za-z0-9_-])(?:${p.regex.source})`, p.regex.flags)),
  // Prefixed tokens neither list names.
  /(?<![A-Za-z0-9_-])ya29\.[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9_-])GOCSPX-[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9_-])(?:sk|rk)_test_[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9_-])whsec_[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9_-])dop_v1_[a-f0-9]{40,}/,
  /(?<![A-Za-z0-9_-])shp(?:at|ss|ca|pa)_[A-Fa-f0-9]{32,}/,
  /(?<![A-Za-z0-9_-])\d{8,10}:AA[A-Za-z0-9_-]{32,}/,
  /\bASIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  // One quantifier per run of whitespace: `\s*[:=]?\s*` backtracks quadratically and ran past the hook timeout.
  /\b(?:authorization|bearer)\b\s*(?:[:=]\s*)?[A-Za-z0-9._-]{20,}/i,
].map((re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));

/** `user:password@` in a URL: the password is masked. */
const URL_PASSWORD_RE = /(\/\/[^\s/:@"']{0,64}:)[^\s/@"']{1,256}(@)/g;

/** An AWS secret key has no prefix: it is known by its label, which a space may separate from the value. */
const AWS_SECRET_RE = /(\baws[ _-]?secret[A-Za-z _-]{0,24}["']?\s{0,64}(?:[:=]\s{0,64})?["']?)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/gi;

const KEY_HEADER_RE = /-----BEGIN[A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_BLOCK_MAX = 20_000;

/**
 * A private key block: from its header to the closing line, or the header alone when none follows closely. A scan with
 * one cursor for the closing line, not a lazy regex, which is quadratic on many headers.
 */
function maskKeyBlocks(text: string): string {
  let out = '';
  let kept = 0;
  let closing = -1;
  KEY_HEADER_RE.lastIndex = 0;
  for (let found = KEY_HEADER_RE.exec(text); found !== null; found = KEY_HEADER_RE.exec(text)) {
    const afterHeader = KEY_HEADER_RE.lastIndex;
    if (closing < afterHeader) {
      closing = text.indexOf('-----END', afterHeader);
      if (closing < 0) closing = text.length;
    }
    let end = afterHeader;
    if (closing < text.length && closing - afterHeader <= KEY_BLOCK_MAX) {
      const tail = text.indexOf('-----', closing + 8);
      end = tail >= 0 && tail - closing <= 60 ? tail + 5 : closing + 8;
    }
    out += text.slice(kept, found.index) + CREDENTIAL_MASK;
    kept = end;
    KEY_HEADER_RE.lastIndex = end;
  }
  return out + text.slice(kept);
}

/**
 * The AWS console's CSV: the label is a column header and the value stands rows below it. After that header, every
 * 40-character base64 word is taken to be a secret key.
 */
function maskAwsCsv(text: string): string {
  const header = /secret access key/i.exec(text);
  if (!header) return text;
  const from = header.index + header[0].length;
  return text.slice(0, from) + text.slice(from).replace(/(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g, CREDENTIAL_MASK);
}

/**
 * A name and its separator, with any legal whitespace (a value may stand on the next line). The value is read
 * separately, and only after a credential name: a match on a harmless name (`https:`) must not consume the text after it.
 * A whitespace run is read once, from the one name before it, so the scan stays linear.
 */
const NAME_RE = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{1,64})\\{0,8}["']?\s*[:=]\s*/g;
/** An optional scheme, then a quoted (possibly escaped) or bare value, read exactly where a name and separator ended. */
const VALUE_RE = /((?:(?:Bearer|Basic|Token|ApiKey)\s+)?)(?:\\{0,8}"((?:[^"\\\r\n]|\\[^"\r\n])+)\\{0,8}"|'([^'\\\r\n]+)'|([^\s"',;&}{<>[\]\\]+))/iy;
/**
 * A cookie header and its `name=value` list: all of it is a credential, whatever the cookies are called. It ends at the
 * first thing that is not part of the list, so the text after it stays.
 */
const COOKIE_LINE_RE = /(?<![A-Za-z0-9_-])((?:set-)?cookie:[ \t]{0,8})[^\s;=,"'[]{1,256}=[^\s;,"']*(?:;[ \t]{0,4}[^\s;=,"']{1,256}(?:=[^\s;,"']*)?)*;?/gi;

/** `pass: 120` is a count: a number under the bare name `pass` is not a password. */
function isCount(name: string, value: string | number): boolean {
  return name.toLowerCase() === 'pass' && /^\d+$/.test(String(value));
}

/** Values that are never a credential: a flag, an empty marker or a type annotation. */
const NOT_A_SECRET = /^(?:true|false|null|none|undefined|string|str|number|int|boolean)$/i;

/** Names that hold a credential wherever they appear, once `-` and `_` are dropped: the name ends with one of these. */
const NAME_ENDINGS = [
  'password', 'passwd', 'secret', 'secretkey', 'apikey', 'accesskey', 'accesskeyid', 'secretaccesskey', 'accesstoken',
  'refreshtoken', 'idtoken', 'authtoken', 'apitoken', 'bottoken', 'bearertoken', 'sessiontoken', 'securitytoken',
  'privatekey', 'signature', 'credential', 'dbpass', 'passphrase', 'accountkey', 'privatetoken', 'secretkeybase',
  'encryptionkey',
];
/** Names that count only as a whole: a longer name that ends with one (next_page_token) is not a credential. */
const WHOLE_NAMES = new Set(['token', 'pwd', 'pass', 'auth', 'authorization', 'cookie', 'setcookie', 'sig']);

export function isCredentialName(name: string): boolean {
  const plain = name.toLowerCase().replace(/[-_]/g, '');
  return WHOLE_NAMES.has(plain) || NAME_ENDINGS.some((end) => plain.endsWith(end));
}

/** The text with every credential replaced by the mask. Unchanged text holds none that these rules know. */
export function maskCredentials(text: string): string {
  let out = text;
  for (const re of SHAPES) out = out.replace(re, CREDENTIAL_MASK);
  out = maskAwsCsv(maskKeyBlocks(out).replace(AWS_SECRET_RE, `$1${CREDENTIAL_MASK}`));
  out = out.replace(URL_PASSWORD_RE, `$1${CREDENTIAL_MASK}$2`).replace(COOKIE_LINE_RE, `$1${CREDENTIAL_MASK}`);
  return maskAssignments(out);
}

function maskAssignments(text: string): string {
  let out = '';
  let kept = 0;
  NAME_RE.lastIndex = 0;
  for (let found = NAME_RE.exec(text); found !== null; found = NAME_RE.exec(text)) {
    if (!isCredentialName(found[1])) continue;
    VALUE_RE.lastIndex = NAME_RE.lastIndex;
    const value = VALUE_RE.exec(text);
    if (value === null) continue;
    const secret = value[2] ?? value[3] ?? value[4];
    // A value that is a mask and nothing else is done; one with a mask and more still has a secret part.
    if (secret === CREDENTIAL_MASK || NOT_A_SECRET.test(secret) || isCount(found[1], secret)) continue;
    // Where the secret itself starts: found from the start of the match, past the scheme and the opening quote.
    const start = NAME_RE.lastIndex + value[0].indexOf(secret, value[1].length);
    out += text.slice(kept, start) + CREDENTIAL_MASK;
    kept = start + secret.length;
    NAME_RE.lastIndex = VALUE_RE.lastIndex;
  }
  return out + text.slice(kept);
}

/** How deep a structured value is walked; past this it is read as text. */
const MAX_DEPTH = 40;

/** A JSON object or array held in a string, or undefined. */
function parseJson(text: string): object | undefined {
  const first = text.trimStart()[0];
  if (first !== '{' && first !== '[') return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Base64 payloads of image, audio and binary blocks: not text, and a rule matching inside one would corrupt it. */
function isBinary(owner: Record<string, unknown>, key: string): boolean {
  return key === 'blob' || (key === 'data' && (owner.type === 'image' || owner.type === 'audio'));
}

/** A value that says nothing: absent, a flag or empty. Anything else at a credential key is the credential. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return true;
  return typeof value === 'object' && Object.keys(value).length === 0;
}

function walk(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    // JSON is read as JSON first: its keys say which values are credentials, however it is laid out. The text rules
    // run first, and when they leave nothing for the keys to find, their result is kept: it still reads as it came,
    // large numbers included.
    const masked = maskCredentials(value);
    const parsed = depth < MAX_DEPTH ? parseJson(masked) : undefined;
    if (parsed !== undefined) {
      const walked = walk(parsed, depth + 1);
      return JSON.stringify(walked) === JSON.stringify(parsed) ? masked : JSON.stringify(walked);
    }
    // The text rules can break JSON (a bare number replaced by the mask): then the keys are read from the original.
    const original = depth < MAX_DEPTH && masked !== value ? parseJson(value) : undefined;
    return original === undefined ? masked : JSON.stringify(walk(original, depth + 1));
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return maskCredentials(JSON.stringify(value));
  if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1));
  const owner = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(owner).map(([key, item]) => {
      // The whole value goes, whatever it looks like: a word such as "string", a list of keys, an object holding one.
      if (isCredentialName(key) && !isEmptyValue(item) && !(typeof item === 'number' && isCount(key, item))) {
        return [key, CREDENTIAL_MASK];
      }
      // A header or parameter list: `{ "name": "X-Api-Key", "value": "..." }`.
      if (key === 'value' && typeof owner.name === 'string' && isCredentialName(owner.name) && !isEmptyValue(item)) {
        return [key, CREDENTIAL_MASK];
      }
      return [key, isBinary(owner, key) ? item : walk(item, depth + 1)];
    }),
  );
}

/** A tool result, of any shape, with every credential masked in every text it carries. The structure is kept. */
export function maskResult(result: unknown): { value: unknown; changed: boolean } {
  const value = walk(result, 0);
  return { value, changed: JSON.stringify(value) !== JSON.stringify(result) };
}

/** True when the text carries anything credential-shaped. */
export function holdsSecret(text: string): boolean {
  return maskResult(text).changed;
}
