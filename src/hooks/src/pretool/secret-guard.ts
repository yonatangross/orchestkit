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
import { LITERAL_DOLLAR, programOf, readCommand, readsScriptFromStdin } from '../lib/shell-words.js';
import { WRITE_SECRET_PATTERNS } from '../lib/write-secret-patterns.js';

const ASSIGNMENT = /(?:api_key|secret_key|api_secret|access_token|auth_token|private_key)\s*[=:]\s*["'][A-Za-z0-9_\-/.+]{16,}["']/i;
const SECRET_VAR = /(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|(?:^|_)KEY$)/;
const SKIPPED = /(?:^|\/)(?:fixtures|__tests__|test-data|testdata)\//i;
// The same rule the earlier scanner applied: a header alone is enough in a file.
const PEM_HEADER = /-{5}BEGIN\s{1,8}(?:(?:RSA|DSA|EC|OPENSSH|PGP)\s{1,8})?PRIVATE KEY-{5}/;
// MDX is scanned like source: real keys land in it.
const DOCS = new Set(['.md', '.txt', '.rst', '.adoc']);

const knownKey = (text: string): string | null =>
  WRITE_SECRET_PATTERNS.find((p) => p.regex.test(text))?.name ??
  SECRET_PATTERNS.find((p) => new RegExp(p.re.source, p.re.flags.replace('g', '')).test(text))?.name ??
  null;

const PRINTERS = new Set(['cat', 'tee', 'base64', 'xxd', 'od', 'hexdump', 'rev', 'tac']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash']);
/** A `$` that was single quoted stands in as a NUL; a shell that reads the text expands it. */
const plain = (text: string): string => text.replaceAll(LITERAL_DOLLAR, '$');
const SCREEN = new Set(['/dev/stderr', '/dev/stdout', '/dev/tty', '/dev/fd/1', '/dev/fd/2']);
/** True when some stdout redirect leaves the terminal (a real file). */
const hidden = (writes: string[]): boolean => writes.some((w) => !SCREEN.has(w));
const variablesIn = (word: string): string[] =>
  [...word.matchAll(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g)].map((m) => m[1] ?? m[2]);

function judgeCommand(command: string, depth = 0): string | null {
  const segments = readCommand(command);
  if (segments === null) return null;
  for (const [at, seg] of segments.entries()) {
    const { program, args } = programOf(seg.words);
    const prints = program === 'echo' || program === 'printf';
    if (prints) {
      const key = knownKey(args.join(' '));
      if (key) return `A literal ${key} is being echoed`;
    }
    // Printed to the terminal: not piped into a program that hides it, not redirected to a file.
    // A pipe into cat, tee, base64 and the like still prints it, and stdout sent to
    // /dev/stderr or the tty is still on screen. Only stdout counts: 2>/dev/null hides nothing.
    const next = segments[at + 1];
    const intoPrinter = seg.piped && next !== undefined && PRINTERS.has(programOf(next.words).program) && !next.piped && !hidden(next.writes);
    if ((seg.piped && !intoPrinter) || hidden(seg.writes)) continue;
    // A shell fed text on stdin runs it (`sh <<EOF ... EOF`, `sh <<< "..."`), and what it prints is on
    // screen. The body is the one the reader parsed, so a near-miss terminator keeps its rest here.
    if (depth < 2 && SHELLS.has(program) && readsScriptFromStdin(args)) {
      for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(plain)]) {
        const found = judgeCommand(text, depth + 1);
        if (found) return found;
      }
    }
    const herePrinted = PRINTERS.has(program) ? seg.hereStrings : [];
    // An unquoted heredoc is expanded by the shell that reads it, so cat prints the variable's value.
    // A quoted delimiter keeps the body literal, and `\$` is a literal dollar in an unquoted one.
    const hereExpanded = PRINTERS.has(program)
      ? seg.heredocBodies.filter((_, i) => seg.heredocExpands[i]).map((body) => body.replaceAll('\\$', LITERAL_DOLLAR))
      : [];
    const printed = prints
      ? args.flatMap(variablesIn)
      : program === 'printenv'
        ? args
        : [...herePrinted, ...hereExpanded].flatMap(variablesIn);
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
