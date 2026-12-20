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
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  // A header with a key body after it, so source that only names the header is left alone.
  { name: 'private-key', re: /-{5}BEGIN[A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-{5}[\s\S]{0,200}?[A-Za-z0-9+/=]{40,}[A-Za-z0-9+/=\s\\]{0,20000}(?:-{5}END[A-Z ]{0,40}-{5})?/g },
  {
    name: 'aws-secret-access-key',
    re: /(?<=(?:aws[_-]?secret[_-]?access[_-]?key|secret[_-]?access[_-]?key)[\s:="',]{1,80})[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
  },
  // Mask-only entries. Wider shapes the MCP transform used to keep in its own
  // list. The prefixes are not anchored on the left, so a credential directly
  // after other text is masked too; measured false positives are in the PR
  // that added them. Every one is linear on any input: the time budgets in
  // __tests__/lib/secret-patterns.test.ts and mcp-output-transform.test.ts
  // run each masker on long adversarial input.
  { name: 'aws-access-key-id', re: /(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g, maskOnly: true },
  { name: 'sk-key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g, maskOnly: true, mcpOnly: true },
  { name: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}(?![A-Za-z0-9])/g, maskOnly: true },
  { name: 'slack-token', re: /xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g, maskOnly: true },
  // A match starts only where a run of base64url characters starts, the dot
  // is checked first, and one lookbehind finds the header, so it stays linear.
  {
    name: 'jwt',
    re: /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?=\.)(?<=eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    maskOnly: true,
  },
  // A private key header on its own, as the MCP transform matched it before
  // the lists were shared. Source code names this header, so the Bash and
  // Read masker keeps reading only the header-plus-body entry above.
  { name: 'private-key-header', re: /-{5}BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-{5}/g, maskOnly: true, mcpOnly: true },
  // The value must follow a space, a colon or an equals sign, and only spaces
  // and tabs may sit around the separator, so the pattern stays linear.
  {
    name: 'bearer-token',
    re: /\b(?:authorization|bearer)\b(?:[ \t]*[:=][ \t]*|[ \t]+)[A-Za-z0-9._-]{20,}/gi,
    maskOnly: true,
    mcpOnly: true,
  },
];

/** The entries the secret guard reads: every entry that is not mask-only. */
export const GUARD_SECRET_PATTERNS: readonly SecretPattern[] = SECRET_PATTERNS.filter((p) => !p.maskOnly);

/** The entries the Bash and Read masker reads: every entry that is not MCP-only. */
export const MASKER_SECRET_PATTERNS: readonly SecretPattern[] = SECRET_PATTERNS.filter((p) => !p.mcpOnly);
