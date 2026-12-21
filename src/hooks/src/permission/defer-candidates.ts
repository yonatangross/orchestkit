/**
 * The commands a Bash deferral pattern is tried against, for permission/headless-defer.
 *
 * A pattern used to be matched against the whole command only, so a deferred command that
 * did not start the line ran unheld. Candidates are now the whole command plus every command
 * inside it:
 *  - each line and each `;`, `&&`, `||` or `|` part, past assignments and wrappers such as sudo;
 *  - the body of `$(...)` and of backticks;
 *  - the script of `bash -c` (and sh, zsh, dash, ksh, ash), the arguments of `eval`, and the
 *    command `xargs` runs;
 *  - a heredoc or here-string, when the command also runs a shell (it may be the shell's input);
 *  - every command the shell tree walk shows (lib/shell-runs.ts), which also follows text that a group,
 *    a subshell or `exec` hands to a shell: `(cat) <<EOF | bash`, `(bash) <<EOF`, `{ bash; } <<< '..'`.
 * The walk runs twice, as written and in its extended reading (lib/shell-runs.ts), and only adds. The scan reads
 * more than runs on purpose: a heredoc counts as reaching any later shell, and backticks count inside single
 * quotes. Only the exact forms in defer-inert-text.ts are read without that text.
 * A lookup (`command -v docker`) is not a run and gives no candidate. A shell with -n only reads its
 * script and runs none of it, so it gives none either.
 *
 * Where the child cannot be read (`eval "$(ssh-agent -s)"`, `bash -c "$CMD"`, `xargs $CMD`) the
 * scan reports it as opaque, and the caller holds the command: fail closed, because the text that
 * will run is not in the command.
 */

import { LITERAL_DOLLAR, programOf, readCommand, readsScriptFromStdin, shellProgram, type Segment } from '../lib/shell-words.js';
import { LIMITS, syntaxOnly, walkRuns, type Limits } from '../lib/shell-runs.js';
import { withoutInertText } from './defer-inert-text.js';

export interface Candidate {
  /** What a pattern is matched against. */
  text: string;
  /** The original source text of that command, quotes and `$` as written, for a log line. */
  source: string;
}

export interface Candidates {
  found: Candidate[];
  /** Source of the first nested command whose program cannot be read, or null. */
  opaque: string | null;
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash']);
/** xargs options that take a separate value. */
const XARGS_VALUED = new Set(['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a', '-J', '-S']);
/** How deep nested commands are read before the rest is treated as unreadable. */
const MAX_DEPTH = 5;
/** More commands than this in one text are not read: the command is held. */
const MAX_SEGMENTS = 5000;
/** A word that is only an expansion: `$CMD`, `${CMD}`, `$(...)`. `$HOME/bin/x` is a path, not this. */
const BARE_EXPANSION = /^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\([\s\S]*\))$/;

const plain = (text: string): string => text.replaceAll(LITERAL_DOLLAR, '$');

/** The options of a shell given these arguments: the words before its first operand. */
function shellOptions(args: string[]): string[] {
  const { operand } = shellProgram(args);
  return args.slice(0, operand < 0 ? undefined : operand);
}
/** A shell that runs a script it reads from stdin. With -n it reads the script and runs none of it. */
const runsStdinScript = (args: string[]): boolean => readsScriptFromStdin(args) && !syntaxOnly(shellOptions(args));

/** An assignment `NAME=value` at the start of a word. The value may be quoted, escaped or a substitution. */
const ASSIGNMENT = /(^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=(?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\$\((?:[^()]|\([^()]*\))*\)|\\[\s\S]|[^\s;&|()'"\\])*/g;

/**
 * What the approver and the hook log see. The value of every assignment is replaced, so an inline
 * credential (`TOKEN=x cmd`, `env TOKEN=x cmd`, `bash -c 'TOKEN=x cmd'`) never reaches the reason.
 * Only the shown text is redacted; matching reads the real text.
 */
const redact = (text: string): string => text.replace(ASSIGNMENT, '$1$2=***');

/** The text a shell expands in an unquoted heredoc body: `\$` and a backslashed backtick are literal. */
const liveBody = (body: string): string => body.replaceAll('\\$', LITERAL_DOLLAR).replaceAll('\\`', '\u0001');

/** The bodies of the live `$(...)` in a word, balanced, with quotes read as text. */
function substitutionBodies(word: string): string[] {
  const bodies: string[] = [];
  let from = 0;
  for (;;) {
    const at = word.indexOf('$(', from);
    if (at < 0) return bodies;
    let depth = 0;
    let j = at + 1;
    for (; j < word.length; j++) {
      const ch = word[j];
      if (ch === "'" || ch === '"') {
        const close = word.indexOf(ch, j + 1);
        if (close < 0) {
          j = word.length;
          break;
        }
        j = close;
      } else if (ch === '\\') j++;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) break;
    }
    bodies.push(word.slice(at + 2, j));
    if (j >= word.length) return bodies;
    from = j + 1;
  }
}

/** The text between backticks. Over-reads a backtick inside single quotes, which only adds a candidate. */
function backtickBodies(command: string): string[] {
  return [...command.matchAll(/`((?:[^`\\]|\\.)*)`/g)].map((match) => match[1]);
}

/** What xargs runs: its arguments past its own options. */
function xargsChild(args: string[]): string[] {
  let i = 0;
  while (i < args.length) {
    const word = args[i];
    if (word === '--') {
      i++;
      break;
    }
    if (!word.startsWith('-') || word.length === 1) break;
    i += XARGS_VALUED.has(word) ? 2 : 1;
  }
  return args.slice(i);
}

/** True when a `command` wrapper in the skipped prefix carries -v or -V: a lookup, not a run. */
function isLookup(skipped: string[]): boolean {
  const at = skipped.indexOf('command');
  return at >= 0 && skipped.slice(at + 1).some((word) => /^-[A-Za-z]*[vV][A-Za-z]*$/.test(word));
}

/** What xargs runs: its child as an argument vector, not shell text, then the same rules as a command of its own. */
function scanXargs(args: string[], depth: number, out: Candidates): void {
  const child = xargsChild(args);
  const { program, args: childArgs } = programOf(child);
  // The program word, past env, sudo and the like: `xargs env $CMD` runs whatever $CMD holds.
  const at = child.length - childArgs.length - 1;
  if (at >= 0 && BARE_EXPANSION.test(child[at])) out.opaque ??= redact(plain(child.join(' ')));
  if (!program) return;
  const text = plain([program, ...childArgs].join(' '));
  out.found.push({ text, source: redact(text) });
  if (SHELLS.has(program)) {
    const script = shellProgram(childArgs).command;
    if (script !== null) scan(plain(script), depth + 1, true, out);
  } else if (program === 'eval' && childArgs.length > 0) {
    scan(plain(childArgs.join(' ')), depth + 1, true, out);
  } else if (program === 'xargs') {
    if (depth + 1 >= MAX_DEPTH) out.opaque ??= redact(text);
    else scanXargs(childArgs, depth + 1, out);
  }
}

/** Programs that pass their input through unchanged. Any other program in a pipeline may rewrite it. */
const PASSTHROUGH = new Set(['cat', 'tee']);

/** A program that carries text on unchanged, or the `}` that closes a brace group (a segment of its own). */
const isCarrier = (program: string): boolean => PASSTHROUGH.has(program) || program === '}';

/** Where the text given to one segment can go. */
interface Reach {
  /** A shell later in the same pipeline reads this segment's output as its script. */
  shell: boolean;
  /** A program on the way to that shell may rewrite the text. */
  rewritten: boolean;
  /**
   * The next shell later in the command that reads a script from stdin and was given no text of its own, or -1. The
   * text may reach it through a group (`{ cat <<EOF; } | bash`, `(cat <<EOF) | bash`), which the segments do not
   * record, so it is treated as reaching it (fail closed).
   */
  laterShell: number;
  /** How many of this segment and those before it are no carrier. */
  rewriters: number;
}

/** The reach of every segment, in one pass from the right, so a long pipeline costs its length once. */
function reachOf(segments: Segment[]): Reach[] {
  const out: Reach[] = new Array(segments.length);
  let laterShell = -1;
  let nextReads = false;
  for (let k = segments.length - 1; k >= 0; k--) {
    const { program, args } = programOf(segments[k].words);
    const passes = PASSTHROUGH.has(program);
    const reads = SHELLS.has(program) && runsStdinScript(args);
    const after = segments[k].piped ? out[k + 1] : undefined;
    const direct = after !== undefined && nextReads;
    // The stage that reads the text counts too: `sed s/x/y/ <<EOF | bash` rewrites it before the shell runs it.
    const rewritten = !passes || (!direct && after?.rewritten === true);
    out[k] = { shell: direct || after?.shell === true, rewritten, laterShell, rewriters: isCarrier(program) ? 0 : 1 };
    if (reads && segments[k].heredocBodies.length === 0 && segments[k].hereStrings.length === 0) laterShell = k;
    nextReads = reads;
  }
  for (let k = 1; k < out.length; k++) out[k].rewriters += out[k - 1].rewriters;
  return out;
}

function scan(command: string, depth: number, nested: boolean, out: Candidates): void {
  const whole = command.trim();
  if (whole) out.found.push({ text: whole, source: redact(whole) });
  if (depth >= MAX_DEPTH) {
    out.opaque ??= redact(whole);
    return;
  }
  for (const body of backtickBodies(command)) scan(body, depth + 1, true, out);

  const segments = readCommand(command);
  if (!segments) {
    // A line the reader cannot parse: split on the same separators instead.
    for (const part of command.split(/\n|;|&&|\|\||\|/)) {
      const trimmed = part.trim();
      if (trimmed) out.found.push({ text: trimmed, source: redact(trimmed) });
    }
    return;
  }

  if (segments.length > MAX_SEGMENTS) {
    out.opaque ??= redact(whole);
    return;
  }

  const reach = reachOf(segments);
  for (const [at, segment] of segments.entries()) {
    for (const word of [...segment.words, ...segment.writes, ...segment.hereStrings]) {
      for (const body of substitutionBodies(word)) scan(body, depth + 1, true, out);
    }
    // The shell that reads this command expands an unquoted heredoc body (`$(...)`, backticks), so what
    // is inside runs whoever the recipient is. A quoted delimiter keeps the body literal.
    segment.heredocBodies.forEach((body, i) => {
      if (!segment.heredocExpands[i]) return;
      const live = liveBody(body);
      for (const inner of [...substitutionBodies(live), ...backtickBodies(live)]) scan(inner, depth + 1, true, out);
    });
    // The recipient runs the text itself only when it is a shell reading its stdin as the script: this
    // segment's program, or any program later in the same pipeline. A program on the way that is not cat
    // or tee may rewrite the text, so the command is held (fail closed).
    const own = programOf(segment.words);
    const piped = SHELLS.has(own.program) && runsStdinScript(own.args) ? { shell: true, rewritten: false } : reach[at];
    const shellAt = !piped.shell && (segment.hereStrings.length > 0 || segment.heredocBodies.length > 0) ? reach[at].laterShell : -1;
    // A group hides the pipe, so every segment from this one up to the shell may have rewritten the text.
    const route =
      shellAt >= 0
        ? { shell: true, rewritten: reach[shellAt - 1].rewriters > (at > 0 ? reach[at - 1].rewriters : 0) }
        : piped;
    if (route.shell) {
      // A `$` that was single quoted here is live in the shell that reads this text.
      for (const text of segment.hereStrings) scan(plain(text), depth + 1, true, out);
      for (const text of segment.heredocBodies) scan(text, depth + 1, true, out);
      if (route.rewritten && (segment.hereStrings.length > 0 || segment.heredocBodies.length > 0)) {
        out.opaque ??= redact(command.slice(segment.start, segment.end).trim());
      }
    }

    const { program, args } = programOf(segment.words);
    if (!program) continue;
    const source = redact(command.slice(segment.start, segment.end).trim());
    const programAt = segment.words.length - args.length - 1;
    if (isLookup(segment.words.slice(0, programAt))) continue;
    out.found.push({ text: plain([program, ...args].join(' ')), source });

    // Inside a command that is itself read from text (eval, -c, xargs, a substitution, a heredoc),
    // a program that is only an expansion is not in the text. Tested on the word as written:
    // programOf keeps only the last path part.
    if (nested && BARE_EXPANSION.test(segment.words[programAt])) out.opaque ??= source;

    if (SHELLS.has(program)) {
      const script = shellProgram(args).command;
      if (script !== null && !syntaxOnly(shellOptions(args))) scan(plain(script), depth + 1, true, out);
    } else if (program === 'eval' && args.length > 0) {
      scan(plain(args.join(' ')), depth + 1, true, out);
    } else if (program === 'xargs') {
      scanXargs(args, depth, out);
    }
  }
}

/**
 * Adds every command the shell tree walk shows. It only adds: the scan above keeps every candidate and every
 * hold it finds. A walk that stopped at its limits holds the command, since what it did not reach may run.
 */
function walk(command: string, out: Candidates, extended: boolean, limits: Limits): void {
  const refused = new Set<string>();
  walkRuns(command, {
    run({ program, args, lookup }) {
      if (!program || lookup) return;
      const text = plain([program, ...args].join(' '));
      out.found.push({ text, source: redact(text) });
    },
    unreadable(text) {
      // The scan has read the command itself. Text nested where it does not look (`su -c`) is scanned here.
      if (!extended || text === command || refused.has(text)) return;
      refused.add(text);
      scan(text, 1, true, out);
    },
    derived() {
      out.opaque ??= redact(command.trim());
    },
    limit: () => {
      out.opaque ??= redact(command.trim());
    },
    enter: () => {},
    leave: () => {},
  }, limits, extended);
}

export function commandCandidates(command: string, limits: Limits = LIMITS): Candidates {
  const out: Candidates = { found: [], opaque: null };
  const rest = withoutInertText(command);
  // The whole command stays a candidate, so a pattern written against its text still matches.
  if (rest !== null) out.found.push({ text: command.trim(), source: redact(command.trim()) });
  scan(rest ?? command, 0, false, out);
  walk(command, out, false, limits);
  walk(command, out, true, limits);
  return out;
}
