/**
 * Known secret formats: the one list read by the secret guard, the Bash and
 * Read output masker (posttool/secret-handler) and the MCP output transform
 * (posttool/mcp-output-transform). Each is anchored by a prefix or a header.
 *
 * An entry marked maskOnly is read by the maskers and not by the guard
 * (GUARD_SECRET_PATTERNS), so adding one never changes a guard decision. An
 * entry also marked mcpOnly is read by the MCP transform alone, not by the
 * Bash and Read masker (MASKER_SECRET_PATTERNS): its shape also matches file
 * names and code that Read, Grep and Glob return.
 * __tests__/lib/secret-patterns.test.ts pins the guard's entries.
 */

export interface SecretPattern {
  readonly name: string;
  readonly re: RegExp;
  /** Masking only: the secret guard does not read this entry. */
  readonly maskOnly?: true;
  /** MCP transform only: the Bash and Read masker does not read it either. Set with maskOnly. */
  readonly mcpOnly?: true;
  /**
   * Text the entry cannot match without. The maskers skip the entry when it
   * is absent, which only saves time; the guard reads `re` alone.
   */
  readonly requires?: RegExp;
  /** What the maskers read in place of `re`, where `re` is slow on long text. It hides at least as much. */
  readonly maskRe?: RegExp;
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { name: 'github-token', re: /\b(?:gh[oprsu]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})\b/g },
  { name: 'gitlab-token', re: /\bgl(?:pat|ptt|dt|rt|oas|agent|imt|soat|cbt|ft|ffct)-[A-Za-z0-9_-]{20,100}\b/g },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{32,128}\b/g },
  { name: 'openai-key', re: /\bsk-(?:proj-[A-Za-z0-9_-]{40,200}|[A-Za-z0-9]{32,100})\b/g },
  { name: 'aws-access-key-id', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ABIA|ACCA)[A-Z0-9]{16}\b/g },
  { name: 'slack-token', re: /\b(?:xox[abeprs]-[A-Za-z0-9-]{20,100}|xapp-\d-[A-Z0-9]+-\d+-[a-f0-9]{64})\b/g },
  { name: 'gcp-api-key', re: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { name: 'stripe-key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{24,}\b/g },
  { name: 'sendgrid-key', re: /\bSG\.[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{22,}/g },
  { name: 'tavily-key', re: /\btvly-[A-Za-z0-9]{20,}\b/g },
  {
    name: 'jwt',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    // Tried once per run of base64url characters, and the parts after it are checked first. It also
    // hides what stands before the header in the same run, such as `x-`.
    maskRe: /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10})[A-Za-z0-9_-]*?\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  },
  // A header with a key body after it, so source that only names the header is left alone.
  { name: 'private-key', re: /-{5}BEGIN[A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-{5}[\s\S]{0,200}?[A-Za-z0-9+/=]{40,}[A-Za-z0-9+/=\s\\]{0,20000}(?:-{5}END[A-Z ]{0,40}-{5})?/g },
  {
    name: 'aws-secret-access-key',
    re: /(?<=(?:aws[_-]?secret[_-]?access[_-]?key|secret[_-]?access[_-]?key)[\s:="',]{1,80})[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
    // The lookbehind runs at every position; without its key name it cannot match.
    requires: /secret[_-]?access[_-]?key/i,
  },
  // Mask-only entries. Wider shapes the MCP transform used to keep in its own
  // list. The prefixes are not anchored on the left, so a credential directly
  // after other text is masked too; measured false positives are in the PR
  // that added them. Every one is linear on any input: the time budgets in
  // __tests__/lib/secret-patterns.test.ts and mcp-output-transform.test.ts
  // run each masker on long adversarial input.
  { name: 'aws-access-key-id', re: /(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g, maskOnly: true },
  { name: 'sk-key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g, maskOnly: true, mcpOnly: true },
  // Stops where another GitHub token prefix starts, so two tokens written
  // together are two matches.
  {
    name: 'github-token',
    re: /gh[pousr]_(?:(?!gh[pousr]_)[A-Za-z0-9]){36,}(?=gh[pousr]_|[^A-Za-z0-9]|$)/g,
    maskOnly: true,
  },
  { name: 'slack-token', re: /xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g, maskOnly: true },
  // A match starts only where a run of base64url characters starts, the dot
  // is checked first, and one lookbehind finds the header, so it stays linear.
  {
    name: 'jwt',
    re: /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?=\.)(?<=eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    maskOnly: true,
    // Member chains in code match the same shape, so only the MCP transform reads it.
    mcpOnly: true,
  },
  // The GitHub token shape the MCP transform used before the lists were
  // shared. Read beside the entry above, it still covers a token whose body
  // ends in another token prefix.
  { name: 'github-token-run', re: /gh[pousr]_[A-Za-z0-9]{36,}(?![A-Za-z0-9])/g, maskOnly: true, mcpOnly: true },
  // A private key header on its own, as the MCP transform matched it before
  // the lists were shared. Source code names this header, so the Bash and
  // Read masker keeps reading only the header-plus-body entry above.
  { name: 'private-key-header', re: /-{5}BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-{5}/g, maskOnly: true, mcpOnly: true },
  // The value follows whitespace, or a colon or an equals sign with optional
  // whitespace around it, on the same line or the next. Each branch has one
  // run of whitespace before a fixed character, so the pattern stays linear.
  {
    name: 'bearer-token',
    re: /\b(?:authorization|bearer)\b(?:\s*[:=]\s*|\s+)[A-Za-z0-9._-]{20,}/gi,
    maskOnly: true,
    mcpOnly: true,
  },
  {
    name: 'npm-token',
    re: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g,
    maskOnly: true,
  },
];

/** The entries the secret guard reads: every entry that is not mask-only. */
export const GUARD_SECRET_PATTERNS: readonly SecretPattern[] = SECRET_PATTERNS.filter((p) => !p.maskOnly);

/** The entries the Bash and Read masker reads: every entry that is not MCP-only. */
export const MASKER_SECRET_PATTERNS: readonly SecretPattern[] = SECRET_PATTERNS.filter((p) => !p.mcpOnly);

export interface SecretSpan {
  readonly start: number;
  readonly end: number;
  readonly name: string;
}

/**
 * Every match of the given patterns on the original text, with overlapping
 * or touching spans merged; a merged span keeps the name of its earliest
 * match. Masking the union means no pattern ever reads another pattern's
 * mask, so the order of the list does not change what is masked.
 */
export function secretSpans(text: string, patterns: readonly SecretPattern[]): SecretSpan[] {
  const found: SecretSpan[] = [];
  for (const { name, re: guardRe, maskRe, requires } of patterns) {
    const re = maskRe ?? guardRe;
    if (requires && !requires.test(text)) continue;
    const global = re.flags.includes('g') ? re : new RegExp(re.source, `${re.flags}g`);
    for (const m of text.matchAll(global)) {
      if (m[0].length > 0) found.push({ start: m.index, end: m.index + m[0].length, name });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: SecretSpan[] = [];
  for (const span of found) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) {
      if (span.end > last.end) merged[merged.length - 1] = { ...last, end: span.end };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

/** Replace each span (from secretSpans) with the label for its name. */
export function maskSpans(text: string, spans: readonly SecretSpan[], label: (name: string) => string): string {
  let out = '';
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start) + label(span.name);
    at = span.end;
  }
  return out + text.slice(at);
}

/**
 * Credential-bearing `name=value` / `name: "value"` pairs (#4510 reviewer
 * pass): SECRET_PATTERNS anchors on key ids and token prefixes, but the
 * VALUE of `X-Amz-Security-Token` or `X-Amz-Signature` is itself the
 * credential, and presigned URLs carry them verbatim. Group 1 is the key plus
 * its separator and is kept; only the value is masked.
 */
const CREDENTIAL_PARAM =
  /\b((?:x-amz-security-token|x-amz-signature|x-amz-credential|x-amz-content-sha256|x-goog-security-token|x-goog-signature|x-goog-credential|security[_-]?token|session[_-]?token|access[_-]?token|signature|sig)["']?\s*[=:]\s*["']?)/
    .source;
export const CREDENTIAL_PARAM_RE = new RegExp(`${CREDENTIAL_PARAM}[^\\s"'&},]+`, 'gi');
/**
 * The same names, for deciding that a text holds a credential. The value must
 * be long enough to be one, so `access_token: string` in documentation is not.
 */
export const CREDENTIAL_PARAM_VALUE_RE = new RegExp(`${CREDENTIAL_PARAM}[A-Za-z0-9%._~+/=-]{16,}`, 'i');

/**
 * `_authToken=value`, `--token value` and `--password=value`, quoted or not, also as a JSON key. For maskText only.
 * An open quote hides the rest of the text, so a quoted part always matches and is read once.
 */
const CREDENTIAL_FLAG_RE =
  /((?:_authToken\\?["']?|--(?:token|password))(?:\s*[=:]\s*|\s+))(?:"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|'[^']*(?:'|$)|[^\s"'])+/gi;

/** `https://user:password@host`: everything between the slashes and the last @ before the path. */
const URL_CREDENTIAL_RE = /(:\/\/)[^\s/]+@/g;

/** How much of a reason or a log line is kept. It bounds the time of every pattern. */
const MAX_TEXT = 16 * 1024;

/** The start of a long text, up to a space: half a token matches no pattern, so it is left out. */
function start(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  let end = MAX_TEXT;
  while (end > 0 && !/\s/.test(text[end - 1])) end--;
  return `${text.slice(0, end)}[cut]`;
}

/**
 * Text for a log line or a permission reason, with every known credential
 * masked. Mask before cutting it any shorter: half a token matches no pattern.
 */
export function maskText(full: string): string {
  const text = start(full);
  const masked = maskSpans(text, secretSpans(text, SECRET_PATTERNS), (name) => `[REDACTED:${name}]`);
  return masked
    .replace(CREDENTIAL_FLAG_RE, '$1[REDACTED:credential]')
    .replace(CREDENTIAL_PARAM_RE, '$1[REDACTED:credential]')
    .replace(URL_CREDENTIAL_RE, '$1[REDACTED:credential]@');
}
