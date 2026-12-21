/**
 * Secret guard: stops secrets being written into files or echoed.
 *
 * Deny: a known key format, a private key header or a `secret_key = "..."`
 * line in Write or Edit content, a literal key given to echo or printf, a
 * secret variable printed to the terminal.
 * Docs and test fixtures are skipped.
 *
 * A command is judged twice and either reading can stop it: segment by segment
 * (readCommand), then command by command through the shell tree (walkRuns), which
 * follows `-c` scripts, `eval`, substitutions and text fed to a shell. Text the
 * tree cannot read is judged by the segment reading, and so are the scripts its
 * segments run; a secret variable printed there asks. A walk that stops at its
 * limits asks. guards.ts denies a line that readCommand cannot read.
 */

import { extname } from 'node:path';
import type { HookContext, HookInput, HookResult } from '../types.js';
import { outputAsk, outputDeny, outputSilentSuccess } from '../lib/common.js';
import { NOOP_CTX } from '../lib/context.js';
import { GUARD_SECRET_PATTERNS } from '../lib/secret-patterns.js';
import { asWritten, LITERAL_DOLLAR, programOf, readCommand, readings, readsScriptFromStdin, shellProgram, type Segment } from '../lib/shell-words.js';
import { canExtend, LIMITS, meter, SHELLS, Stop, syntaxOnly, walkRuns, type Limits, type Output, type Run } from '../lib/shell-runs.js';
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
  GUARD_SECRET_PATTERNS.find((p) => new RegExp(p.re.source, p.re.flags.replace('g', '')).test(text))?.name ??
  null;

const PRINTERS = new Set(['cat', 'tee', 'base64', 'xxd', 'od', 'hexdump', 'rev', 'tac']);
const SCREEN = new Set(['/dev/stderr', '/dev/stdout', '/dev/tty', '/dev/fd/1', '/dev/fd/2']);
/** `>&1` and `>&2` copy the terminal's descriptors: still on screen. */
const SCREEN_FDS = new Set(['1', '2']);
/** True when some stdout redirect leaves the terminal (a real file). */
const hidden = (writes: string[]): boolean => writes.some((w) => !SCREEN.has(w));
const printsSecret = (name: string): string => `This prints the secret variable ${name} into the conversation`;
const variablesIn = (word: string): string[] =>
  [...word.matchAll(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g)].map((m) => m[1] ?? m[2]);

/** Segment `at` prints to the terminal: not redirected to a file, and not piped into anything but one printer. */
function segmentOnScreen(segments: Segment[], at: number): boolean {
  const seg = segments[at];
  const next = segments[at + 1];
  const intoPrinter = seg.piped && next !== undefined && PRINTERS.has(programOf(next.words).program) && !next.piped && !hidden(next.writes);
  return !((seg.piped && !intoPrinter) || hidden(seg.writes));
}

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
    if (!segmentOnScreen(segments, at)) continue;
    // A shell fed text on stdin runs it (`sh <<EOF ... EOF`, `sh <<< "..."`), and what it prints is on
    // screen. The body is the one the reader parsed, so a near-miss terminator keeps its rest here.
    if (depth < 2 && SHELLS.has(program) && readsScriptFromStdin(args)) {
      for (const text of [...seg.heredocBodies, ...seg.hereStrings.map(asWritten)]) {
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
    if (name) return printsSecret(name);
  }
  return null;
}

type Verdict = { decision: 'deny' | 'ask'; reason: string } | null;

const UNREAD = 'This command could not be read in full';
/** Nested text this deep is not read: the guard asks. */
const MAX_NEST = 4;
/** The same limits, with the time left before `end`: one deadline for a walk and every walk nested in it. */
const until = (limits: Limits, end: number): Limits => ({ ...limits, deadline: end - limits.now() });

/** True when what a run or a text prints reaches the terminal: not captured, not in a file, and only printers after it. */
function onScreen(writes: string[], output: Output): boolean {
  const files = [...writes, ...output.files].filter((file) => !SCREEN_FDS.has(file));
  if (output.captured || hidden(files)) return false;
  for (const next of output.into()) if (!PRINTERS.has(next)) return false;
  return true;
}

/** The secret variable a run prints to the terminal, judged with the same rules as a segment. */
function judgeRun({ program, args, writes, output, here }: Run): string | null {
  const prints = program === 'echo' || program === 'printf';
  if (prints) {
    const key = knownKey(args.join(' '));
    if (key) return `A literal ${key} is being echoed`;
  }
  // On screen: not text in the command, not written to a file here or around it, and every program it
  // goes through on the way (cat, tee, base64 and the like) prints it again. The pipeline is read last:
  // it costs work, and only a run that prints a secret pays it.
  // A printer such as cat prints the text the shell expands onto its stdin: `cat <<<$NAME`.
  const printed = prints ? args.flatMap(variablesIn) : program === 'printenv' ? args : PRINTERS.has(program) ? here.flatMap(variablesIn) : [];
  const name = printed.find((v) => SECRET_VAR.test(v));
  return name && onScreen(writes, output) ? printsSecret(name) : null;
}

/**
 * The scripts a command runs as text, read from its words: a shell's `-c`, `eval`, `su -c`, and a shell or
 * eval that find -exec or xargs starts. Used where the tree refused the command, so only the segment reader
 * has its words.
 */
function scriptsIn(words: string[]): string[] {
  const { program, args } = programOf(words);
  if (SHELLS.has(program)) {
    const { command, operand } = shellProgram(args);
    return command !== null && !syntaxOnly(args.slice(0, operand)) ? [command] : [];
  }
  if (program === 'eval') return [args.join(' ')];
  const at = args.findIndex((word) =>
    program === 'su' || program === 'runuser' ? /^(?:-\w*c|--(?:session-)?command)$/.test(word) : word === 'eval' || SHELLS.has(word.replace(/^.*\//, '')),
  );
  if (at < 0) return [];
  if (program === 'su' || program === 'runuser') return [args[at + 1] ?? ''];
  return program === 'find' || program === 'xargs' ? scriptsIn(args.slice(at)) : [];
}

/**
 * Text the shell tree refused as a whole. Its segments were judged by the segment reading; the scripts nested
 * in them were not. Each segment whose output reaches the terminal is walked on its own, and a segment the
 * tree refuses too gives up the scripts its words carry. Returns the reason to ask, if any: the tree did not
 * read the text, so even a print found in one of its parts asks rather than denies.
 */
function judgeRefused(text: string, limits: Limits, depth: number, extended: boolean): string | null {
  const segments = depth < MAX_NEST ? readCommand(text) : null;
  // Nested too deep, or neither reader can read it: an unterminated quote or `$(`, which a shell refuses too.
  // guards.ts denies such a line at the top; nested, it asks.
  if (!segments) return UNREAD;
  const end = limits.now() + limits.deadline;
  const { charge } = meter(limits);
  // Do not rescan the padding of a long command for every segment.
  const whole = text.trim();
  for (const [at, seg] of segments.entries()) {
    if (!segmentOnScreen(segments, at)) continue;
    const source = text.slice(seg.start, seg.end);
    const part = segments.length > 1 && source.trim() !== whole;
    let scripts = part ? [source] : scriptsIn(seg.words).map(asWritten);
    if (extended && !part) {
      // A second shell reads the script after this one expanded it: the extended reading judges both forms.
      try {
        scripts = scriptsIn(seg.words).flatMap((script) => readings(script, charge));
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        return UNREAD;
      }
    }
    for (const script of scripts) {
      const found = judgeRuns(script, until(limits, end), depth + 1, part, extended);
      if (found) return found.reason;
    }
  }
  return null;
}

/**
 * Every command the shell tree shows, in the order it runs: the first deny wins, else the first ask.
 * `judgedTop` says the segment reading already judged the top level of `command`. `extended` picks the reading
 * of walkRuns.
 */
export function judgeRuns(command: string, limits: Limits = LIMITS, depth = 0, judgedTop = true, extended = false): Verdict {
  const found: { denied?: string | null; asked?: string | null } = {};
  const end = limits.now() + limits.deadline;
  walkRuns(
    command,
    {
      run(run) {
        found.denied ??= judgeRun(run);
      },
      unreadable(text, output) {
        if (found.denied || !onScreen([], output)) return;
        // Top-level text the segment reading has not judged is judged by it here, then the scripts nested in it.
        found.asked ??= (judgedTop && text === command ? null : judgeCommand(text)) ?? judgeRefused(text, until(limits, end), depth, extended);
      },
      limit: () => (found.asked ??= UNREAD),
      enter() {},
      leave() {},
    },
    limits,
    extended,
  );
  const { denied, asked } = found;
  if (denied) return { decision: 'deny', reason: denied };
  return asked ? { decision: 'ask', reason: asked.startsWith(UNREAD) ? asked : `${UNREAD}: ${asked}` } : null;
}

export function secretGuard(input: HookInput, ctx: HookContext = NOOP_CTX, limits: Limits = LIMITS): HookResult {
  const tool = input.tool_name;
  if (tool === 'Bash') {
    const command = input.tool_input.command || '';
    const found = judgeCommand(command);
    let verdict: Verdict = found ? { decision: 'deny', reason: found } : judgeRuns(command, limits);
    // The extended reading can only make the verdict stricter.
    if (verdict?.decision !== 'deny' && canExtend(command)) {
      const more = judgeRuns(command, limits, 0, true, true);
      if (more?.decision === 'deny' || !verdict) verdict = more;
    }
    if (!verdict) return outputSilentSuccess();
    ctx.log('secret-guard', `${verdict.decision}: ${verdict.reason}`);
    const advice = `${verdict.reason}. Check it exists with \`test -n "$NAME"\` instead.`;
    return verdict.decision === 'deny' ? outputDeny(advice) : outputAsk(advice);
  }

  const path = input.tool_input.file_path || '';
  const content = (tool === 'Write' ? input.tool_input.content : tool === 'Edit' ? input.tool_input.new_string : '') || '';
  if (!content || !path || DOCS.has(extname(path).toLowerCase()) || SKIPPED.test(path)) return outputSilentSuccess();

  const key = knownKey(content) ?? (PEM_HEADER.test(content) ? 'private key block' : ASSIGNMENT.test(content) ? 'secret assignment' : null);
  if (!key) return outputSilentSuccess();
  ctx.log('secret-guard', `deny: ${key} in ${path}`);
  return outputDeny(`Secret detected in file content (${key}): ${path}. Use an environment variable or a secret manager.`);
}
