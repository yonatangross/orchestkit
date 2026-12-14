/**
 * Models a subset of Bash 5.3 parsing only. Known forms that Bash reads
 * differently on a second pass return unreadable. A tree cannot prove what
 * a shell will run and provides no security boundary.
 */
export interface Word {
  raw: string;
  /** Braces, globs and variables stay unexpanded. */
  value: string;
  subs: { kind: string; text: string; list: Pipeline[] }[];
}
export interface Redirect {
  /** Number of command words preceding this redirect. */
  afterWords: number;
  fd?: string;
  op: string;
  target: Word;
  here?: { text: string; expands: boolean; subs: Word['subs'] };
}
export interface Command {
  words: Word[];
  group?: { kind: string; list: Pipeline[]; condition?: Pipeline[]; iteration?: Word[] };
  redirects: Redirect[];
}
export interface Pipeline { commands: Command[]; pipes: string[]; separator: string; prefixes?: string[] }
export type ShellTree = { kind: 'ok'; list: Pipeline[] } | { kind: 'unreadable' };

const reserved = ['{', '}', 'if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done',
  'select', 'case', 'esac', 'in', '[[', ']]', 'function', 'coproc', '!', 'time'];

function requireSyntax(ok: unknown): asserts ok {
  if (!ok) throw new SyntaxError();
}

// Brace expansion precedes substitution. Every alternative must preserve word syntax.
function checkBraceWord(text: string, bare: boolean) {
  // Brace expansion reads quotes differently. Refuse words containing both
  // a brace shape and a substitution opener regardless of quoting.
  const open = text.indexOf('{'), close = text.lastIndexOf('}');
  if (open >= 0 && close > open && /,|\.\./.test(text.slice(open + 1, close))) {
    requireSyntax(!/[$<>]\(|`|\$\{(?![a-zA-Z_]\w*\})/.test(text));
  }
  if (!bare) return;
  const plain = text.replace(/\$\{[a-zA-Z_]\w*\}/g, '@');
  requireSyntax(/[{}]/.test(plain) && !/['"`\\#()[\]]|\$(?![a-zA-Z_])/.test(plain));
  for (const [, body] of plain.matchAll(/\{([^{}]*)\}/g)) {
    if (body.includes('..') && !body.includes(',')) {
      requireSyntax(/^(?:[+-]?\d+\.\.[+-]?\d+|[a-z]\.\.[a-z]|[A-Z]\.\.[A-Z])(?:\.\.[+-]?\d+)?$/.test(body));
    }
  }
}

export function readTree(source: string): ShellTree {
  // Charge source scans (including decoded text) and node fanout. All nested
  // readers share both limits, including legacy backticks.
  let remaining = 262144;
  function charge(cost: number, depth: number) {
    remaining -= cost;
    requireSyntax(remaining >= 0 && depth <= 32);
  }

  function reader(s: string, level: number) {
    charge(s.length, level);
    let i = 0;
    let context: { hasHeredoc: boolean } | undefined;
    let pending: Redirect[] = [];
    // Match logical tokens without rewriting the source. Quotes, comments and
    // literal heredocs still need access to physical lines.
    function joined(pos: number) {
      while (s[pos] === '\\' && s[pos + 1] === '\n') pos += 2;
      return pos;
    }
    function endOf(text: string) {
      let pos = i;
      for (let j = 0; j < text.length; j++) {
        if (j) pos = joined(pos);
        if (s[pos++] !== text[j]) return -1;
      }
      return pos;
    }
    const at = (text: string) => endOf(text) >= 0;
    function take(...choices: string[]) {
      for (const text of choices) {
        const end = endOf(text);
        if (end >= 0) { i = end; return text; }
      }
      return '';
    }
    function space() {
      const blanks = /(?:[ \t]|\\\n)*(?:#[^\n]*)?/y;
      blanks.lastIndex = i;
      blanks.test(s);
      i = blanks.lastIndex;
    }
    const processAt = (pos: number) => (s[pos] === '<' || s[pos] === '>') && s[joined(pos + 1)] === '(';
    // A process substitution can continue a word. It is not an operator
    // boundary for reserved words, prefix options or a descriptor close.
    function boundary(end: number) {
      const next = joined(end);
      requireSyntax(!processAt(next));
      return next === s.length || /[ \t\n;&|()<>]/.test(s[next]);
    }
    function keyword(k: string) {
      const end = endOf(k);
      return end >= 0 && boundary(end);
    }

    function descriptor() {
      if (!/[\d{]/.test(s[i] ?? '')) return '';
      let end = i, fd = '';
      while (end < s.length && /[\w{}]/.test(s[end])) {
        fd += s[end];
        end = joined(end + 1);
      }
      // A subscript can span word boundaries. Decline before tokenizing it.
      requireSyntax(s[end] !== '[' || !/^\{[a-zA-Z_]\w*$/.test(fd));
      if (!/^(?:\d+|\{[a-zA-Z_]\w*\})$/.test(fd) || !/[<>]/.test(s[end] ?? '') || processAt(end)) return '';
      requireSyntax(fd[0] === '{' || Number(fd) <= 2147483647);
      i = end;
      return fd;
    }

    function hereLine(expands: boolean) {
      let line = '';
      for (;;) {
        requireSyntax(i < s.length);
        const nl = s.indexOf('\n', i);
        const end = nl < 0 ? s.length : nl;
        let slash = end;
        while (slash > i && s[slash - 1] === '\\') slash--;
        const join = expands && nl >= 0 && (end - slash) % 2 === 1;
        line += s.slice(i, join ? end - 1 : end);
        i = end + Number(nl >= 0);
        if (!join) return line;
      }
    }

    // Groups share the enclosing line's queue. Substitutions start their own.
    function newline(depth: number) {
      i++;
      for (const r of pending) {
        const expands = r.target.raw.replace(/\\\n/g, '') === r.target.value;
        const lines: string[] = [];
        for (;;) {
          let line = hereLine(expands);
          if (r.op === '<<-') line = line.replace(/^\t+/, '');
          if (line === r.target.value) break;
          requireSyntax(!context || !line.startsWith(r.target.value) || !line.includes(')'));
          lines.push(`${line}\n`);
        }
        const text = lines.join('');
        const subs = expands ? reader(text, depth).word(depth, 'body').subs : [];
        r.here = { text, expands, subs };
      }
      pending = [];
    }

    function word(depth: number, mode?: 'body' | 'literal' | 'prefix'): Word {
      charge(8, depth);
      const start = i, body = mode === 'body';
      const subs: Word['subs'] = [];
      let value = '', quoted = false, braces = false, parameter = false;
      while (i < s.length) {
        i = joined(i);
        if (i === s.length) break;
        const c = s[i], next = s[i + 1];
        const bare = !quoted && !body;
        if (bare && /[ \t\n;&|()<>]/.test(c) && !processAt(i)) break;
        if (c === '\\' && (bare || (next && (body ? '\\$`' : '"\\$`').includes(next)))) {
          requireSyntax(next !== undefined);
          value += next;
          i += 2;
        } else if (!body && c === '"') {
          quoted = !quoted;
          i++;
        } else if (bare && c === "'") {
          const end = s.indexOf("'", i + 1);
          requireSyntax(end >= 0);
          value += s.slice(i + 1, end);
          i = end + 1;
        } else if (c === '`') {
          const from = i++;
          let text = '';
          while (i < s.length && s[i] !== '`') {
            if (s[i] === '\\' && (/[\\$`]/.test(s[i + 1]) || (quoted && s[i + 1] === '"'))) i++;
            text += s[i++];
          }
          requireSyntax(s[i++] === '`' && !s.slice(from, i).includes('\\\n'));
          subs.push({ kind: c, text, list: reader(text, depth + 1).script() });
          value += s.slice(from, i);
        } else if (at('$$')) {
          requireSyntax(!quoted || !(at('$$(') || at('$${') || at('$$[')));
          value += take('$$');
        } else if (at('$(') || (bare && processAt(i))) {
          requireSyntax(!at('$((') && !at('<((') && !at('>(('));
          const kind = take('$(', '<(', '>('), from = i, outer = pending;
          const enclosing = context;
          pending = [];
          context = { hasHeredoc: false };
          const inner = list(')', depth + 1);
          requireSyntax(!pending.length);
          pending = outer;
          context = enclosing;
          subs.push({ kind, text: s.slice(from, i - 1), list: inner });
          value += `${kind}${s.slice(from, i)}`;
        } else {
          if (at('${')) { requireSyntax(bare); parameter = true; }
          requireSyntax(!at('$[') && !(bare && (at("$'") || at('$"'))));
          if (bare && (c === '{' || c === '}')) braces = true;
          value += s[i++];
        }
      }
      requireSyntax(!quoted && (body || start < i));
      const raw = s.slice(start, i);
      if (!body && (braces || parameter || raw.includes('{'))) {
        const text = raw.replace(/\\\n/g, '');
        const assignment = mode === 'prefix' && /^[a-zA-Z_]\w*(?:\[[\w@]+\])?\+?=/.test(text);
        if (assignment || mode === 'literal') requireSyntax(!parameter);
        else checkBraceWord(text, braces || parameter);
      }
      return { raw, value, subs };
    }

    function command(depth: number): Command {
      charge(16, depth);
      const words: Word[] = [], redirects: Redirect[] = [];
      let beforeProgram = true;
      let group: Command['group'];
      if (at('(') || keyword('{')) {
        requireSyntax(!at('(('));
        const kind = s[i++];
        group = { kind, list: list(kind === '(' ? ')' : '}', depth + 1) };
      } else if (keyword('for')) {
        take('for');
        space();
        const iteration = [word(depth)];
        requireSyntax(/^[a-zA-Z_]\w*$/.test(iteration[0].raw.replace(/\\\n/g, '')));
        space();
        if (keyword('in')) {
          take('in');
          space();
          while (i < s.length && !at(';') && !at('\n')) {
            iteration.push(word(depth));
            space();
          }
        }
        requireSyntax(at(';') || at('\n'));
        if (at(';')) i++;
        skipLines(depth);
        requireSyntax(keyword('do'));
        take('do');
        group = { kind: 'for', iteration, list: list('done', depth + 1) };
      } else if (keyword('while') || keyword('until') || keyword('if')) {
        const kind = take('while', 'until', 'if');
        const condition = list(kind === 'if' ? 'then' : 'do', depth + 1);
        group = { kind, condition, list: list(kind === 'if' ? 'fi' : 'done', depth + 1) };
      } else {
        requireSyntax(!reserved.some(keyword));
      }
      for (;;) {
        space();
        const fd = descriptor();
        const op = processAt(i) ? '' : take('&>>', '&>', '<<<', '<<-', '<<', '<&', '>&', '<>', '>>', '>|', '<', '>');
        if (op) {
          space();
          // A bare dash closes a descriptor. It cannot start a longer target.
          if ((op === '>&' || op === '<&') && at('-')) requireSyntax(boundary(i + 1));
          const target = word(depth, op.startsWith('<<') ? 'literal' : undefined);
          if (at('<') || at('>')) {
            const raw = target.raw.replace(/\\\n/g, '');
            requireSyntax(!/^\{[a-zA-Z_]\w*\}$/.test(raw));
            requireSyntax(op === '>&' || op === '<&' || !/^\d+$/.test(raw));
          }
          const r = { afterWords: words.length, fd: fd || undefined, op, target };
          redirects.push(r);
          if (op === '<<' || op === '<<-') {
            requireSyntax(!target.subs.length);
            if (context) context.hasHeredoc = true;
            pending.push(r);
          }
        } else if (i >= s.length || /[\n;&|()]/.test(s[i])) break;
        else {
          requireSyntax(!group);
          // Bash can print leading redirects after the command in a substitution.
          if (!words.length && redirects.length) requireSyntax(!reserved.some(keyword));
          const w = word(depth, beforeProgram ? 'prefix' : undefined);
          // Assignments and redirects leave the command name pending. After
          // the name, allow simple argument globs such as file[0-9].
          const token = w.raw.replace(/\\\n/g, '');
          if (/^[a-zA-Z_]\w*\[/.test(token)) {
            const assignment = /^[a-zA-Z_]\w*\[[\w@]+\]\+?=/.test(w.raw);
            requireSyntax(assignment || (!beforeProgram && /^[a-zA-Z_]\w*\[[\w!^-]+\]/.test(w.raw)));
          } else if (beforeProgram) beforeProgram = /^[a-zA-Z_]\w*\+?=/.test(token);
          words.push(w);
        }
      }
      requireSyntax(group || words.length || redirects.length);
      return { words, group, redirects };
    }

    function skipLines(depth: number) {
      space();
      while (at('\n')) { newline(depth); space(); }
    }

    function list(close: string, depth: number): Pipeline[] {
      charge(8, depth);
      const result: Pipeline[] = [];
      let needsCommand = false;
      for (;;) {
        skipLines(depth);
        const closed = !close ? i === s.length : close === ')' ? at(')') : keyword(close);
        if (closed) {
          requireSyntax(!needsCommand && (!close || result.length));
          take(close);
          return result;
        }
        const prefixes: string[] = [];
        while (keyword('!') || keyword('time')) {
          charge(8, depth);
          const prefix = take('!', 'time');
          prefixes.push(prefix);
          space();
          if (prefix === 'time' && keyword('-p')) { prefixes.push(take('-p')); space(); }
          if (prefix === 'time' && keyword('--')) { prefixes.push(take('--')); space(); }
        }
        const commands = [command(depth)], pipes: string[] = [];
        while (at('|') && !at('||')) {
          pipes.push(take('|&', '|'));
          skipLines(depth);
          commands.push(command(depth));
        }
        const separator = take('&&', '||', ';', '&');
        // Bash can drop this separator when printing a substitution after a heredoc.
        if (separator === ';') requireSyntax(!at('&') && !context?.hasHeredoc);
        needsCommand = separator.length === 2;
        requireSyntax(separator || at('\n') || i === s.length || (close === ')' && at(')')));
        result.push({ commands, prefixes, pipes, separator: separator || (at('\n') ? '\n' : '') });
      }
    }

    function script() {
      const result = list('', level);
      requireSyntax(!pending.length);
      return result;
    }
    return { word, script };
  }

  try {
    requireSyntax(source.length <= 131072 && !source.includes('\0'));
    return { kind: 'ok', list: reader(source, 0).script() };
  } catch {
    return { kind: 'unreadable' };
  }
}
