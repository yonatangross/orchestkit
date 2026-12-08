/**
 * Secret guard: stops secrets being written into files or echoed.
 *
 * Deny: a known key format, a private key header or a `secret_key = "..."`
 * line in Write or Edit content, a literal key given to echo or printf, a
 * secret variable printed to the terminal.
 * Docs and test fixtures are skipped. Anything it cannot read is allowed.
 */

import { extname } from 'node:path';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputDeny, outputSilentSuccess } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import { SECRET_PATTERNS } from '../lib/secret-patterns.js';
import { programOf, readCommand } from '../lib/shell-words.js';
import { WRITE_SECRET_PATTERNS } from '../lib/write-secret-patterns.js';

const ASSIGNMENT = /(?:api_key|secret_key|api_secret|access_token|auth_token|private_key)\s*[=:]\s*["'][A-Za-z0-9_\-/.+]{16,}["']/i;
const SECRET_VAR = /(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY)/;
const SKIPPED = /(?:^|\/)(?:fixtures|__tests__|test-data|testdata)\//i;
// The same rule the earlier scanner applied: a header alone is enough in a file.
const PEM_HEADER = /-{5}BEGIN\s{1,8}(?:(?:RSA|DSA|EC|OPENSSH|PGP)\s{1,8})?PRIVATE KEY-{5}/;
// MDX is scanned like source: real keys land in it.
const DOCS = new Set(['.md', '.txt', '.rst', '.adoc']);

const knownKey = (text: string): string | null =>
  WRITE_SECRET_PATTERNS.find((p) => p.regex.test(text))?.name ??
  SECRET_PATTERNS.find((p) => new RegExp(p.re.source, p.re.flags.replace('g', '')).test(text))?.name ??
  null;

function judgeCommand(command: string): string | null {
  const segments = readCommand(command);
  if (segments === null) return null;
  for (const seg of segments) {
    const { program, args } = programOf(seg.words);
    const prints = program === 'echo' || program === 'printf';
    if (prints) {
      const key = knownKey(args.join(' '));
      if (key) return `A literal ${key} is being echoed`;
    }
    // Printed to the terminal: not piped into another program, not redirected.
    if (seg.piped || seg.writes.length > 0) continue;
    const printed = prints
      ? args.flatMap((a) => [...a.matchAll(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g)].map((m) => m[1] ?? m[2]))
      : program === 'printenv'
        ? args
        : [];
    const name = printed.find((v) => SECRET_VAR.test(v));
    if (name) return `This prints the secret variable ${name} into the conversation`;
  }
  return null;
}

export function secretGuard(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  const tool = input.tool_name;
  if (tool === 'Bash') {
    const found = judgeCommand(input.tool_input.command || '');
    if (!found) return outputSilentSuccess();
    ctx.log('secret-guard', `deny: ${found}`);
    return outputDeny(`${found}. Check it exists with \`test -n "$NAME"\` instead.`);
  }

  const path = input.tool_input.file_path || '';
  const content = (tool === 'Write' ? input.tool_input.content : tool === 'Edit' ? input.tool_input.new_string : '') || '';
  if (!content || !path || DOCS.has(extname(path).toLowerCase()) || SKIPPED.test(path)) return outputSilentSuccess();

  const key = knownKey(content) ?? (PEM_HEADER.test(content) ? 'private key block' : ASSIGNMENT.test(content) ? 'secret assignment' : null);
  if (!key) return outputSilentSuccess();
  ctx.log('secret-guard', `deny: ${key} in ${path}`);
  return outputDeny(`Secret detected in file content (${key}): ${path}. Use an environment variable or a secret manager.`);
}
