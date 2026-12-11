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
  ...WRITE_SECRET_PATTERNS.map((p) => p.regex),
  /\bASIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  // One quantifier per run of whitespace: `\s*[:=]?\s*` backtracks quadratically and ran past the hook timeout.
  /\b(?:authorization|bearer)\b\s*(?:[:=]\s*)?[A-Za-z0-9._-]{20,}/i,
].map((re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));

/** `user:password@` in a URL: the password is masked. */
const URL_PASSWORD_RE = /(\/\/[^\s/:@"']{0,64}:)[^\s/@"']{1,256}(@)/g;

/** An AWS secret key has no prefix: it is known by its label, which a space may separate from the value. */
const AWS_SECRET_RE = /(\baws[_-]?secret[A-Za-z_-]{0,24}["']?[ \t]{0,8}(?:[:=][ \t]{0,8})?["']?)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/gi;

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
 * A name and its separator. The value is read separately, and only after a credential name: a match on a harmless name
 * (`https:`) must not consume the text after it. Both are bounded, so the scan stays linear.
 */
const NAME_RE = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{1,64})["']?[ \t]{0,8}[:=][ \t]{0,8}/g;
/** An optional scheme, then a quoted or bare value, read exactly where a name and separator ended. */
const VALUE_RE = /((?:(?:Bearer|Basic|Token|ApiKey)[ \t]{1,8})?)(?:"((?:[^"\\\r\n]|\\.){6,})"|'([^'\\\r\n]{6,})'|([^\s"',;&}{<>[\]]{6,}))/iy;

/** Names that hold a credential wherever they appear, once `-` and `_` are dropped: the name ends with one of these. */
const NAME_ENDINGS = [
  'password', 'passwd', 'secret', 'secretkey', 'apikey', 'accesskey', 'accesskeyid', 'secretaccesskey', 'accesstoken',
  'refreshtoken', 'idtoken', 'authtoken', 'apitoken', 'bottoken', 'bearertoken', 'sessiontoken', 'securitytoken',
  'privatekey', 'signature', 'credential',
];
/** Names that count only as a whole: a longer name that ends with one (next_page_token) is not a credential. */
const WHOLE_NAMES = new Set(['token', 'pwd', 'authorization', 'cookie', 'setcookie', 'sig']);

function isCredentialName(name: string): boolean {
  const plain = name.toLowerCase().replace(/[-_]/g, '');
  return WHOLE_NAMES.has(plain) || NAME_ENDINGS.some((end) => plain.endsWith(end));
}

/** The text with every credential replaced by the mask. Unchanged text holds none that these rules know. */
export function maskCredentials(text: string): string {
  let out = text;
  for (const re of SHAPES) out = out.replace(re, CREDENTIAL_MASK);
  out = maskKeyBlocks(out).replace(AWS_SECRET_RE, `$1${CREDENTIAL_MASK}`);
  return maskAssignments(out.replace(URL_PASSWORD_RE, `$1${CREDENTIAL_MASK}$2`));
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
    if (secret.includes(CREDENTIAL_MASK)) continue;
    // Where the secret itself starts: after the scheme, and after the opening quote when there is one.
    const start = VALUE_RE.lastIndex - secret.length - (value[4] === undefined ? 1 : 0);
    out += text.slice(kept, start) + CREDENTIAL_MASK;
    kept = start + secret.length;
    NAME_RE.lastIndex = VALUE_RE.lastIndex;
  }
  return out + text.slice(kept);
}

/** True when the text carries anything credential-shaped. */
export function holdsSecret(text: string): boolean {
  return maskCredentials(text) !== text;
}
