/**
 * A small reader for shell commands, for the two PreToolUse guards.
 *
 * It reads quoting, separators, redirects, comments and heredocs. Anything it
 * cannot read gives null, and pretool/guards.ts denies a Bash call it gives null for.
 */

/** Stands in for a `$` that is single quoted or escaped, so it never expands. */
export const LITERAL_DOLLAR = '\u0000';

/** A parameter reference the outer shell expands: `$NAME`, `${...}` or `$1`. The braces stop at a `{`, so a run of unclosed `${` stays linear. */
const REFERENCE = /\$(?:[A-Za-z_]\w*|\{[^{}\n]*\}|\d)/y;

/** How many characters are read between two looks at the limits. */
const CHARGE_EVERY = 4096;

/**
 * The text a second shell reads after the first one expanded it: a `-c` or `eval` script, a here-string or
 * heredoc fed to a shell, what echo prints into one. `text` holds a literal `$` as LITERAL_DOLLAR; every other
 * `$` was live in the first shell. A live reference is replaced by its value before the second shell reads a
 * character, so no backslash or quote of the second shell keeps it literal: `bash -c "echo \\$T"` and
 * `bash -c "echo '$T'"` both print the value of T. Each live reference is rewritten so the second reader takes
 * it as live too: an odd run of backslashes before it loses one, and inside single quotes the quotes are closed
 * around `"$T"`. Literal dollars become `$`, which the second shell expands. Comments, heredoc bodies and
 * `$(..)` of the second shell are not tracked, so an apostrophe there misplaces the quotes: callers judge this
 * reading as well as the plain one (`readings`), never instead of it.
 */
export function outerExpanded(text: string, charge: (cost: number) => void = () => {}): string {
  const out: string[] = [];
  let state: 'plain' | 'single' | 'double' | 'ansi' = 'plain';
  let charged = 0;
  for (let i = 0; i < text.length; i++) {
    if (i - charged >= CHARGE_EVERY) {
      charge(i - charged);
      charged = i;
    }
    const c = text[i];
    REFERENCE.lastIndex = i;
    const reference = c === '$' ? REFERENCE.exec(text)?.[0] : undefined;
    if (reference) {
      if (state === 'single') out.push(`'"${reference}"'`);
      else if (state === 'ansi') out.push(`'"${reference}"$'`);
      else {
        // Counted on the input, where each run of backslashes is read once. The last one of an odd run was
        // pushed on its own, below.
        let slashes = 0;
        while (text[i - 1 - slashes] === '\\') slashes++;
        if (slashes % 2 === 1) out.pop();
        out.push(reference);
      }
      i += reference.length - 1;
      continue;
    }
    const next = text[i + 1];
    if (state === 'single') {
      if (c === "'") state = 'plain';
    } else if (state === 'ansi') {
      if (c === '\\' && next !== undefined) {
        out.push(c + next);
        i++;
        continue;
      }
      if (c === "'") state = 'plain';
    } else if (c === '\\') {
      // A backslash before a live reference is counted when the reference is read.
      if (next !== '$' && next !== undefined) {
        out.push(c + (next === LITERAL_DOLLAR ? '$' : next));
        i++;
        continue;
      }
    } else if (state === 'double') {
      if (c === '"') state = 'plain';
    } else if (c === "'") state = 'single';
    else if (c === '"') state = 'double';
    else if ((c === '$' || c === LITERAL_DOLLAR) && next === "'") {
      out.push("$'");
      i++;
      state = 'ansi';
      continue;
    }
    out.push(c === LITERAL_DOLLAR ? '$' : c);
  }
  charge(text.length - charged);
  return out.join('');
}

/** The text of a script with its literal dollars as `$`: what the first reading judges. */
export const asWritten = (text: string): string => text.replaceAll(LITERAL_DOLLAR, '$');

/**
 * The texts the extended reading judges for a script a second shell reads: as written, then as outerExpanded reads
 * it when that differs. `charge` counts the characters read and may throw to stop.
 */
export function readings(text: string, charge: (cost: number) => void): string[] {
  const written = asWritten(text);
  // Without a live dollar nothing was expanded.
  if (!text.includes('$')) return [written];
  const expanded = outerExpanded(text, charge);
  return expanded === written ? [written] : [written, expanded];
}

export interface Segment {
  words: string[];
  /** Files the segment writes with `>` or `>>`. */
  writes: string[];
  /** True when stdout goes into a pipe. */
  piped: boolean;
  /** Words given to the segment as a here-string (`<<<`). */
  hereStrings: string[];
  /** The body text of each heredoc given to the segment, in order. */
  heredocBodies: string[];
  /**
   * Whether the shell that reads each heredoc expands its body (`$(...)`, backticks, `$VAR`): true
   * when the delimiter was not quoted. A quoted delimiter (`<<'EOF'`, `<<"EOF"`, `<<\EOF`) keeps the
   * body literal. Parallel to heredocBodies.
   */
  heredocExpands: boolean[];
  /** Where the segment sits in the command text: `command.slice(start, end)` is its source. */
  start: number;
  end: number;
}

interface PendingHeredoc {
  delimiter: string;
  /** `<<-` strips leading tabs, and only tabs, from the terminator line. */
  dash: boolean;
  /** The delimiter word held a quote or a backslash. */
  quoted: boolean;
  seg: Segment;
}

const newSegment = (): Segment => ({
  words: [],
  writes: [],
  piped: false,
  hereStrings: [],
  heredocBodies: [],
  heredocExpands: [],
  start: 0,
  end: 0,
});

const SEPARATORS = new Set([';', '\n', '&', '|', '(', ')']);

export function readCommand(command: string): Segment[] | null {
  const segments: Segment[] = [];
  let seg: Segment = newSegment();
  let word = '';
  let hasWord = false;
  let redirect: 'write' | 'read' | 'heredoc' | 'other' | 'herestring' | null = null;
  let heredocDash = false;
  let segStart = -1;
  let wordQuoted = false;
  const heredocs: PendingHeredoc[] = [];

  const endWord = (): void => {
    if (!hasWord) return;
    if (redirect === 'write') seg.writes.push(word);
    else if (redirect === 'heredoc') heredocs.push({ delimiter: word, dash: heredocDash, quoted: wordQuoted, seg });
    else if (redirect === 'herestring') seg.hereStrings.push(word);
    else if (redirect === null) seg.words.push(word);
    redirect = null;
    word = '';
    hasWord = false;
    wordQuoted = false;
  };
  const endSegment = (piped: boolean, end: number): void => {
    endWord();
    seg.piped = piped;
    seg.start = segStart < 0 ? end : segStart;
    seg.end = end;
    if (seg.words.length > 0 || seg.writes.length > 0 || seg.hereStrings.length > 0) segments.push(seg);
    seg = newSegment();
    segStart = -1;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (segStart < 0 && c !== ' ' && c !== '\t' && !SEPARATORS.has(c)) segStart = i;
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      word += command.slice(i + 1, end).replaceAll('$', LITERAL_DOLLAR);
      hasWord = true;
      wordQuoted = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === '\\' && '"\\$`\n'.includes(command[j + 1] ?? '')) {
          j++;
          word += command[j] === '$' ? LITERAL_DOLLAR : command[j];
        } else {
          word += command[j];
        }
      }
      if (j >= command.length) return null;
      hasWord = true;
      wordQuoted = true;
      i = j;
    } else if (c === '\\') {
      const next = command[++i];
      if (next !== undefined && next !== '\n') {
        word += next === '$' ? LITERAL_DOLLAR : next;
        hasWord = true;
        wordQuoted = true;
      }
    } else if (c === '#' && !hasWord) {
      const end = command.indexOf('\n', i);
      i = end < 0 ? command.length : end - 1;
    } else if (c === '$' && command[i + 1] === '(') {
      // A substitution: keep it inside the word so the word reads as unknown.
      let depth = 0;
      let j = i + 1;
      for (; j < command.length; j++) {
        const ch = command[j];
        // A parenthesis inside quotes is text, not nesting: $(printf ")").
        if (ch === "'" || ch === '"') {
          let k = j + 1;
          while (k < command.length && command[k] !== ch) k += ch === '"' && command[k] === '\\' ? 2 : 1;
          if (k >= command.length) return null;
          j = k;
        } else if (ch === '\\') j++;
        else if (ch === '(') depth++;
        else if (ch === ')' && --depth === 0) break;
      }
      if (j >= command.length) return null;
      word += command.slice(i, j + 1);
      hasWord = true;
      i = j;
    } else if (c === '>') {
      // fd N> is that descriptor's file, not stdout: 2>/dev/null leaves stdout where it was.
      const fd = /^\d$/.test(word) ? word : '1';
      if (/^\d$/.test(word)) {
        word = '';
        hasWord = false;
        wordQuoted = false;
      }
      endWord();
      if (command[i + 1] === '>' || command[i + 1] === '|') i++;
      if (command[i + 1] === '&') {
        i++;
        redirect = 'read';
      } else {
        redirect = fd === '1' ? 'write' : 'other';
      }
    } else if (c === '<') {
      endWord();
      if (command[i + 1] === '<' && command[i + 2] !== '<') {
        i++;
        heredocDash = command[i + 1] === '-';
        if (heredocDash) i++;
        redirect = 'heredoc';
      } else {
        const here = command[i + 1] === '<' && command[i + 2] === '<';
        while (command[i + 1] === '<') i++;
        redirect = here ? 'herestring' : 'read';
      }
    } else if (c === ' ' || c === '\t') {
      endWord();
    } else if (SEPARATORS.has(c)) {
      const doubled = (c === '|' || c === '&') && command[i + 1] === c;
      endSegment(c === '|' && !doubled, i);
      if (doubled) i++;
      if (c === '\n' && heredocs.length > 0) {
        // One pass over the lines after this one: `line` starts at `next`, and `last` is the end of the
        // last line read, so the outer loop goes on after the bodies.
        let next = i + 1;
        let last = i;
        for (const heredoc of heredocs.splice(0)) {
          const first = next;
          let terminator = -1;
          // The terminator is the delimiter alone on its line. Only <<- strips leading tabs.
          const ends = (line: string): boolean => (heredoc.dash ? line.replace(/^\t+/, '') : line) === heredoc.delimiter;
          while (terminator < 0 && next <= command.length) {
            const newline = command.indexOf('\n', next);
            last = newline < 0 ? command.length : newline;
            if (ends(command.slice(next, last))) terminator = next;
            next = last + 1;
          }
          const bodyEnd = terminator < 0 ? command.length : terminator - 1;
          heredoc.seg.heredocBodies.push(bodyEnd > first ? command.slice(first, bodyEnd) : '');
          heredoc.seg.heredocExpands.push(!heredoc.quoted);
        }
        i = last;
      }
    } else {
      word += c;
      hasWord = true;
    }
  }
  endSegment(false, command.length);
  return segments;
}

/** Shell words that stand before a command: `if true; then rm -rf x` runs rm. */
const COMMAND_OPENERS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);

/**
 * Wrappers that run the rest of the line: the options that take a value and
 * how many plain arguments come before the command (timeout DURATION).
 */
const WRAPPER_ARGS: Record<string, { valued: string[]; positional: number }> = {
  sudo: { valued: ['-u', '-g', '-C', '-h', '-p', '-r', '-t', '-U', '-D', '-R'], positional: 0 },
  doas: { valued: ['-u', '-C'], positional: 0 },
  env: { valued: ['-u', '-C', '-S'], positional: 0 },
  nohup: { valued: [], positional: 0 },
  time: { valued: ['-f', '-o'], positional: 0 },
  command: { valued: [], positional: 0 },
  nice: { valued: ['-n'], positional: 0 },
  exec: { valued: ['-a'], positional: 0 },
  timeout: { valued: ['-s', '-k'], positional: 1 },
  stdbuf: { valued: ['-i', '-o', '-e'], positional: 0 },
  ionice: { valued: ['-c', '-n', '-p', '-t'], positional: 0 },
};

/** Long shell options that take a separate value: --rcfile file, --init-file file. */
const SHELL_VALUED_LONG = new Set(['--rcfile', '--init-file']);
/** Operands that name the shell's own stdin as the script. */
const STDIN_PATHS = new Set(['-', '/dev/stdin', '/dev/fd/0']);

/**
 * How a shell given these arguments gets its program: the first operand after -c, or its stdin (-s, no
 * operand, or a stdin path as the operand), or a script file operand. Options are read only up to the first
 * word that is not one, or to `--`: after the script operand, a -c belongs to the script. A short option
 * cluster takes one value for each o or O letter in it (`-eo pipefail`, `-euo pipefail`, `-oO a b`), and
 * `+o` and `+O` take one. `operand` is the index of the first word that is not an option, or -1.
 */
export function shellProgram(args: string[]): { command: string | null; scriptFile: boolean; operand: number } {
  let i = 0;
  let wantsCommand = false;
  let wantsStdin = false;
  while (i < args.length) {
    const word = args[i];
    if (word === '--') {
      i++;
      break;
    }
    if (word === '-' || !/^[-+]/.test(word)) break;
    i++;
    if (word.startsWith('--')) {
      if (SHELL_VALUED_LONG.has(word)) i++;
      continue;
    }
    const letters = word.slice(1);
    if (word[0] === '-' && letters.includes('c')) wantsCommand = true;
    if (word[0] === '-' && letters.includes('s')) wantsStdin = true;
    i += [...letters].filter((letter) => letter === 'o' || letter === 'O').length;
  }
  const word = args[i];
  const operand = word === undefined ? -1 : i;
  if (wantsCommand) return { command: word ?? null, scriptFile: false, operand };
  if (wantsStdin || word === undefined || STDIN_PATHS.has(word)) return { command: null, scriptFile: false, operand };
  return { command: null, scriptFile: true, operand };
}

/** True when a shell given these arguments reads its program from stdin (no -c, no script file). */
export const readsScriptFromStdin = (args: string[]): boolean => {
  const { command, scriptFile } = shellProgram(args);
  return command === null && !scriptFile;
};

/** The program and its arguments, past assignments and wrappers like sudo. */
export function programOf(words: string[]): { program: string; args: string[] } {
  let i = 0;
  for (;;) {
    // Assignments, and the words that open a command in if, while and { } bodies.
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || COMMAND_OPENERS.has(words[i]))) i++;
    // A wrapper can be named by its path: /usr/bin/env bash.
    const spec = WRAPPER_ARGS[(words[i] ?? '').split('/').pop() ?? ''];
    if (!spec) break;
    i++;
    let positional = spec.positional;
    while (i < words.length) {
      const w = words[i];
      if (w === '--') {
        i++;
        break;
      }
      if (w.startsWith('-') && w.length > 1) {
        i += spec.valued.includes(w) ? 2 : 1;
      } else if (positional > 0) {
        positional--;
        i++;
      } else break;
    }
  }
  const program = (words[i] ?? '').split('/').pop() ?? '';
  return { program, args: words.slice(i + 1) };
}
