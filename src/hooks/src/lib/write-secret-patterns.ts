/**
 * Formats refused in written or echoed text, copied from the scanner this guard
 * replaced. They are looser than the output masker's list on purpose.
 */

export const WRITE_SECRET_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: 'OpenAI API Key', regex: /sk-[A-Za-z0-9]{20,}/ },
  { name: 'Anthropic API Key', regex: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'GitHub PAT (classic)', regex: /ghp_[A-Za-z0-9]{36,}/ },
  { name: 'GitHub PAT (fine-grained)', regex: /github_pat_[A-Za-z0-9_]{30,}/ },
  { name: 'AWS Access Key', regex: /(?:AKIA|ASIA)[A-Z0-9]{16}/ },
  { name: 'GCP API Key', regex: /AIza[A-Za-z0-9_-]{35}/ },
  { name: 'Stripe Secret Key', regex: /sk_live_[A-Za-z0-9]{24,}/ },
  { name: 'Stripe Publishable Key', regex: /pk_live_[A-Za-z0-9]{24,}/ },
  { name: 'Twilio API Key', regex: /SK[0-9a-f]{32}/ },
  { name: 'SendGrid API Key', regex: /SG\.[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{22,}/ },
  { name: 'Slack Token', regex: /xox[bpras]-[A-Za-z0-9-]{10,}/ },
  { name: 'Tavily API Key', regex: /tvly-[A-Za-z0-9]{20,}/ },
  { name: 'Mem0 API Key', regex: /m0-[A-Za-z0-9]{20,}/ },
  { name: 'JWT Token', regex: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];
