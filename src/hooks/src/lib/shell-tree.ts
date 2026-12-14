/** Bounded Bash subset. No expansion or command execution. */
export interface Word {
  raw: string;
  value: string;
  elements?: Word[];
  subs: { kind: string; text: string; list: Pipeline[] }[];
}
export interface Redirect {
  /** Number of command words preceding this redirect. */
  afterWords: number;
  /** Original spelling. Compare numeric descriptors by number (02 and 2). */
  fd?: string;
  op: string;
  target: Word;
  here?: { text: string; expands: boolean; subs: Word['subs'] };
}
interface Clause { patterns: Word[]; list: Pipeline[]; ending: string }
interface Branch { condition?: Pipeline[]; list: Pipeline[] }
export interface Command {
  words: Word[];
  definition?: { name: string; body: Command };
  group?: {
    kind: string; list: Pipeline[]; condition?: Pipeline[];
    /** Variable followed by explicit words. implicitArgs means the loop omitted its in clause. */
    iteration?: Word[]; implicitArgs?: boolean;
    expression?: Word;
    branches?: Branch[];
    clauses?: Clause[];
  };
  redirects: Redirect[];
}
export interface Pipeline { commands: Command[]; pipes: string[]; separator: string; prefixes?: string[] }
export type ShellTree = { kind: 'ok'; list: Pipeline[] } | { kind: 'unreadable' };

function requireSyntax(ok: unknown): asserts ok {
  if (!ok) throw new SyntaxError();
}

// Byte escapes in an ANSI string may together encode a single UTF-8 character.
function ansi(text: string) {
  const escapes: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b',
    f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
  const value = text.replace(/(?:\\(?:x[\da-fA-F]{1,2}|[0-7]{1,3}))+|\\(?:u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|c[\s\S]|[\s\S])/g, part => {
    const c = part[1];
    if (/^[0-7x]$/.test(c)) {
      requireSyntax(c !== 'x' || part.length > 2);
      const bytes = part.slice(1).split('\\').map(b => b[0] === 'x' ? Number.parseInt(b.slice(1), 16) : Number.parseInt(b, 8));
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes));
    }
    if (c === 'u' || c === 'U') return String.fromCodePoint(Number.parseInt(part.slice(2), 16));
    if (c === 'c') {
      requireSyntax(part.length === 3 && part[2] !== '\\');
      return String.fromCharCode(part[2] === '?' ? 127 : part.charCodeAt(2) & 31);
    }
    return escapes[c] ?? part;
  });
  requireSyntax(!value.includes('\0'));
  return value;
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
    let i = 0, substitutions = 0;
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
    function match(re: RegExp) {
      re.lastIndex = i;
      const token = re.exec(s)?.[0] ?? '';
      i += token.length;
      return token;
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
          requireSyntax(!substitutions || !line.startsWith(r.target.value) || !line.includes(')'));
          lines.push(`${line}\n`);
        }
        const text = lines.join('');
        const subs = expands ? reader(text, depth).word(depth, { body: true }).subs : [];
        r.here = { text, expands, subs };
      }
      pending = [];
    }

    // Nested expression text stays intact. Its substitutions belong to the outer word.
    function word(depth: number, options: {
      body?: boolean; close?: string; subs?: Word['subs']; quotedParam?: boolean; forHeader?: boolean; arrays?: boolean;
    } = {}): Word {
      const { body, close, subs = [], quotedParam, forHeader } = options;
      charge(8, depth);
      const start = i;
      let elements: Word[] | undefined;
      let value = '', quoted = false, parens = 0, separators = 0;
      while (i < s.length) {
        i = joined(i);
        if (i === s.length) break;
        const literal = match(body ? /[^$`\\]+/y : quoted ? /[^"$`\\]+/y : /[^ \t\n$`\\'";&|()<>{}[\]]+/y);
        if (literal) { value += literal; continue; }
        const c = s[i], next = s[i + 1];
        const bare = !quoted && !body;
        if (bare && close && at(close) && (close !== ']]' || (keyword(close) && /[ \t\n()]/.test(s[i - 1])))) break;
        if (bare && close === ']]') {
          if (c === '(') parens++;
          if (c === ')') parens--;
          requireSyntax(parens >= 0 && parens + depth <= 32 && c !== ';');
        }
        if (bare && (close === '))' || close === ')') && c === ';') separators++;
        if (bare && options.arrays && !close && at('(') && /^[a-zA-Z_]\w*\+?=$/.test(value)) {
          requireSyntax(value === s.slice(start, i));
          elements = [];
          i++;
          skipLines(depth);
          while (!at(')')) {
            const element = word(depth + 1);
            elements.push(element);
            for (const sub of element.subs) subs.push(sub);
            skipLines(depth);
          }
          i++;
          requireSyntax(boundary(i));
          value = s.slice(start, i);
          break;
        }
        if (bare && !close && /[ \t\n;&|()<>]/.test(c) && !processAt(i)) break;
        if (c === '\\' && (bare || (next && (body ? '\\$`\n' : '"\\$`\n').includes(next)))) {
          requireSyntax(next !== undefined);
          if (next !== '\n') value += next;
          i += 2;
        } else if (bare && !quotedParam && at("$'")) {
          take("$'");
          const from = i;
          while (i < s.length && !at("'")) i += s[i] === '\\' ? 2 : 1;
          requireSyntax(at("'"));
          value += ansi(s.slice(from, i++));
        } else if (bare && at('$"')) {
          quoted = true;
          take('$"');
        } else if (!body && c === '"') {
          quoted = !quoted;
          i++;
        } else if (bare && !quotedParam && c === "'") {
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
          value += take('$$');
        } else if (at('${') || at('$((') || (bare && c === '(' && (close === '))' || close === ')'))) {
          const from = i;
          const end = at('${') ? '}' : c === '(' ? ')' : '))';
          take('$((', '${', '(');
          i = joined(i);
          if (end === '}') requireSyntax(/[\w@*#?$!-]/.test(s[i] ?? ''));
          // In a double-quoted default operand, apostrophes are ordinary data.
          const inherit = end === '}' && (quoted || quotedParam) && !/^[!#]?[\w]+[%#/]/.test(s.slice(i));
          word(depth + 1, { close: end, subs, quotedParam: inherit });
          take(end);
          value += s.slice(from, i);
        } else if (at('$(') || (bare && processAt(i) && close !== '))' && close !== ')')) {
          const kind = take('$(', '<(', '>('), from = i, outer = pending;
          pending = [];
          substitutions++;
          const inner = list(')', depth + 1);
          substitutions--;
          requireSyntax(!pending.length);
          pending = outer;
          subs.push({ kind, text: s.slice(from, i - 1), list: inner });
          value += `${kind}${s.slice(from, i)}`;
        } else {
          requireSyntax(!at('$[') && !(bare && close === '))' && c === ')'));
          value += s[i++];
        }
      }
      requireSyntax(separators === (forHeader ? 2 : 0));
      requireSyntax(!quoted && !parens && (close ? at(close) : body || start < i));
      return { raw: s.slice(start, i), value, subs, elements };
    }

    function expression(depth: number, end: string, forHeader = false) {
      take(end === ']]' ? '[[' : '((');
      const expr = word(depth + 1, { close: end, forHeader });
      if (end === ']]') requireSyntax(expr.raw.trim() && !/(?:&&|\|\||==|!=|=~)\s*$/.test(expr.raw));
      take(end);
      return expr;
    }

    function command(depth: number): Command {
      charge(16, depth);
      const words: Word[] = [], redirects: Redirect[] = [];
      let beforeProgram = true;
      let group: Command['group'];
      const named = keyword('function');
      if (named) { take('function'); space(); }
      const name = match(named ? /[\w.:-]+/y : /[\w.:-]+(?=[ \t]*\([ \t]*\))/y);
      if (name) {
        space();
        const parens = match(/\([ \t]*\)/y);
        requireSyntax(named || parens);
        skipLines(depth);
        const block = command(depth + 1);
        requireSyntax(block.group);
        return { words, redirects, definition: { name, body: block } };
      }
      requireSyntax(!named);
      if (at('((') || keyword('[[')) {
        const kind = at('((') ? '((' : '[[';
        group = { kind, list: [], expression: expression(depth, kind === '((' ? '))' : ']]') };
      } else if (at('(') || keyword('{')) {
        const kind = s[i++];
        group = { kind, list: list(kind === '(' ? ')' : '}', depth + 1) };
      } else if (keyword('case')) {
        take('case');
        space();
        const subject = word(depth);
        skipLines(depth);
        requireSyntax(keyword('in'));
        take('in');
        const clauses: Clause[] = [];
        skipLines(depth);
        while (!keyword('esac')) {
          if (at('(')) { i++; space(); }
          const patterns = [word(depth)];
          space();
          while (at('|')) { i++; space(); patterns.push(word(depth)); space(); }
          requireSyntax(at(')'));
          i++;
          const commands = list('clause', depth + 1);
          const ending = take(';;&', ';;', ';&');
          clauses.push({ patterns, list: commands, ending });
          skipLines(depth);
          requireSyntax(ending || keyword('esac'));
        }
        take('esac');
        group = { kind: 'case', expression: subject, clauses, list: [] };
      } else if (keyword('for') || keyword('select')) {
        const kind = take('for', 'select');
        space();
        const arithmetic = kind === 'for' && at('((') ? expression(depth, '))', true) : undefined;
        const iteration = arithmetic ? [] : [word(depth)];
        requireSyntax(arithmetic || /^[a-zA-Z_]\w*$/.test(iteration[0].raw.replace(/\\\n/g, '')));
        space();
        const implicitArgs = !arithmetic && !keyword('in');
        if (!arithmetic && !implicitArgs) {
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
        group = { kind, implicitArgs, iteration: arithmetic ? undefined : iteration, expression: arithmetic, list: list('done', depth + 1) };
      } else if (keyword('if')) {
        take('if');
        const condition = list('then', depth + 1);
        const branches: Branch[] = [];
        group = { kind: 'if', condition, list: list('branch', depth + 1), branches };
        while (keyword('elif')) {
          take('elif');
          const test = list('then', depth + 1);
          branches.push({ condition: test, list: list('branch', depth + 1) });
        }
        if (keyword('else')) {
          take('else');
          branches.push({ list: list('fi', depth + 1) });
        } else take('fi');
      } else if (keyword('while') || keyword('until')) {
        const kind = take('while', 'until');
        const condition = list('do', depth + 1);
        group = { kind, condition, list: list('done', depth + 1) };
      } else {
        requireSyntax(!['}', 'do', 'done', 'then', 'else', 'elif', 'fi', 'esac', ']]', 'in', 'coproc', '!', 'time'].some(keyword));
      }
      for (;;) {
        space();
        const fd = descriptor();
        const op = processAt(i) ? '' : take('&>>', '&>', '<<<', '<<-', '<<', '<&', '>&', '<>', '>>', '>|', '<', '>');
        if (op) {
          space();
          // A bare dash closes a descriptor. It cannot start a longer target.
          if ((op === '>&' || op === '<&') && at('-')) requireSyntax(boundary(i + 1));
          const target = word(depth);
          if (at('<') || at('>')) {
            const raw = target.raw.replace(/\\\n/g, '');
            requireSyntax(!/^\{[a-zA-Z_]\w*(?:\[[\s\S]*\])?\}$/.test(raw));
            requireSyntax(op === '>&' || op === '<&' || !/^\d+$/.test(raw));
          }
          const r = { afterWords: words.length, fd: fd || undefined, op, target };
          redirects.push(r);
          if (op === '<<' || op === '<<-') {
            requireSyntax(!target.subs.length);
            pending.push(r);
          }
        } else if (i >= s.length || /[\n;&|()]/.test(s[i])) break;
        else {
          requireSyntax(!group);
          const w = word(depth, { arrays: beforeProgram });
          // Assignments and redirects leave the command name pending. After
          // the name, allow simple argument globs such as file[0-9].
          const token = w.raw.replace(/\\\n/g, '');
          if (/^[a-zA-Z_]\w*\[/.test(token)) {
            const assignment = /^[a-zA-Z_]\w*\[[\w@]+\]\+?=/.test(w.raw);
            requireSyntax(assignment || (!beforeProgram && /^[a-zA-Z_]\w*\[[\w!^,.*+:-]*\]/.test(w.raw)));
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
        const clause = close === 'clause', branch = close === 'branch';
        // Leave these terminators for the compound command that owns them.
        if (clause && (at(';;') || at(';&') || keyword('esac'))) {
          requireSyntax(!needsCommand);
          return result;
        }
        if (branch && ['elif', 'else', 'fi'].some(keyword)) {
          requireSyntax(!needsCommand && result.length);
          return result;
        }
        const closed = !close ? i === s.length : close === ')' ? at(')') : !clause && !branch && keyword(close);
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
        const clauseEnd = clause && (at(';;') || at(';&'));
        const separator = clauseEnd ? '' : take('&&', '||', ';', '&');
        needsCommand = separator.length === 2;
        requireSyntax(clauseEnd || separator || at('\n') || i === s.length || (close === ')' && at(')')));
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
