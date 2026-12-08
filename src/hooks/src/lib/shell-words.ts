/**
 * A small reader for shell commands, for the two PreToolUse guards.
 *
 * It reads quoting, separators, redirects, comments and heredocs. Anything it
 * cannot read gives null, and a guard that gets null allows the call.
 */

/** Stands in for a `$` that is single quoted or escaped, so it never expands. */
export const LITERAL_DOLLAR = '\u0000';

export interface Segment {
  words: string[];
  /** Files the segment writes with `>` or `>>`. */
  writes: string[];
  /** True when stdout goes into a pipe. */
  piped: boolean;
}

const SEPARATORS = new Set([';', '\n', '&', '|', '(', ')']);

export function readCommand(command: string): Segment[] | null {
  const segments: Segment[] = [];
  let seg: Segment = { words: [], writes: [], piped: false };
  let word = '';
  let hasWord = false;
  let redirect: 'write' | 'read' | 'heredoc' | null = null;
  const heredocs: string[] = [];

  const endWord = (): void => {
    if (!hasWord) return;
    if (redirect === 'write') seg.writes.push(word);
    else if (redirect === 'heredoc') heredocs.push(word);
    else if (redirect === null) seg.words.push(word);
    redirect = null;
    word = '';
    hasWord = false;
  };
  const endSegment = (piped: boolean): void => {
    endWord();
    seg.piped = piped;
    if (seg.words.length > 0 || seg.writes.length > 0) segments.push(seg);
    seg = { words: [], writes: [], piped: false };
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      word += command.slice(i + 1, end).replaceAll('$', LITERAL_DOLLAR);
      hasWord = true;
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
      i = j;
    } else if (c === '\\') {
      const next = command[++i];
      if (next !== undefined && next !== '\n') {
        word += next === '$' ? LITERAL_DOLLAR : next;
        hasWord = true;
      }
    } else if (c === '#' && !hasWord) {
      const end = command.indexOf('\n', i);
      i = end < 0 ? command.length : end - 1;
    } else if (c === '$' && command[i + 1] === '(') {
      // A substitution: keep it inside the word so the word reads as unknown.
      let depth = 0;
      let j = i + 1;
      for (; j < command.length; j++) {
        if (command[j] === '(') depth++;
        else if (command[j] === ')' && --depth === 0) break;
      }
      if (j >= command.length) return null;
      word += command.slice(i, j + 1);
      hasWord = true;
      i = j;
    } else if (c === '>') {
      if (/^\d$/.test(word)) {
        word = '';
        hasWord = false;
      }
      endWord();
      if (command[i + 1] === '>' || command[i + 1] === '|') i++;
      if (command[i + 1] === '&') {
        i++;
        redirect = 'read';
      } else {
        redirect = 'write';
      }
    } else if (c === '<') {
      endWord();
      if (command[i + 1] === '<' && command[i + 2] !== '<') {
        i++;
        if (command[i + 1] === '-') i++;
        redirect = 'heredoc';
      } else {
        while (command[i + 1] === '<') i++;
        redirect = 'read';
      }
    } else if (c === ' ' || c === '\t') {
      endWord();
    } else if (SEPARATORS.has(c)) {
      const doubled = (c === '|' || c === '&') && command[i + 1] === c;
      endSegment(c === '|' && !doubled);
      if (doubled) i++;
      if (c === '\n' && heredocs.length > 0) {
        const lines = command.slice(i + 1).split('\n');
        let used = 0;
        for (const delimiter of heredocs.splice(0)) {
          while (used < lines.length && lines[used].trim() !== delimiter) used++;
          used++;
        }
        i += lines.slice(0, used).join('\n').length + 1;
      }
    } else {
      word += c;
      hasWord = true;
    }
  }
  endSegment(false);
  return segments;
}

const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'nice', 'exec']);

/** The program and its arguments, past assignments and wrappers like sudo. */
export function programOf(words: string[]): { program: string; args: string[] } {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || WRAPPERS.has(words[i]) || (i > 0 && words[i].startsWith('-') && WRAPPERS.has(words[i - 1])))) i++;
  const program = (words[i] ?? '').split('/').pop() ?? '';
  return { program, args: words.slice(i + 1) };
}
