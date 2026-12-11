/**
 * Known secret formats, read by the secret guard and the output masker (by
 * construction, one list). Each is anchored by a prefix or a header.
 */

export interface SecretPattern {
  readonly name: string;
  readonly re: RegExp;
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { name: 'github-token', re: /\b(?:gh[oprsu]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})\b/g },
  { name: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'huggingface-token', re: /\bhf_[A-Za-z0-9]{34,}\b/g },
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
];
