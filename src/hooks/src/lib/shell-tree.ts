/**
 * Models a subset of Bash 5.3 parsing only. Known forms that Bash reads
 * differently on a second pass return unreadable. A tree cannot prove what
 * a shell will run and provides no security boundary.
 */
export interface Word {
  raw: string;
  /** Braces, globs, parameters and arithmetic stay unexpanded. */
  value: string;
  /** Element substitutions are also in subs on this word. Visit them once. */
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
/** A missing condition identifies the else branch. */
interface Branch { condition?: Pipeline[]; list: Pipeline[] }
export interface Command {
  words: Word[];
  /** Definitions have no command words. The body runs only when called. */
  definition?: { name: string; body: Command };
  group?: {
    /** Visit expression, iteration, condition, list, branches and clauses whenever present. */
    kind: string; list: Pipeline[]; condition?: Pipeline[];
    /** Variable followed by explicit words. implicitArgs means the loop omitted its in clause. */
    iteration?: Word[]; implicitArgs?: boolean;
    /** Unexpanded text. Arithmetic operands may contain commands as text. */
    expression?: Word;
    branches?: Branch[];
    clauses?: Clause[];
  };
  redirects: Redirect[];
}
export interface Pipeline { commands: Command[]; pipes: string[]; separator: string; prefixes?: string[] }
export type ShellTree = { kind: 'ok'; list: Pipeline[] } | { kind: 'unreadable' };

/** Structural children in word and redirect order. Check node.definition first to distinguish
 * a deferred body (including its redirects) from commands evaluated at this point. */
export function* childLists(node: Command | Word): Generator<Pipeline[]> {
  if ('subs' in node) {
    for (const sub of node.subs) yield sub.list;
    return;
  }
  const { definition, group, words, redirects } = node;
  if (definition) yield [{ commands: [definition.body], pipes: [], separator: '' }];
  if (group) {
    if (group.expression) yield* childLists(group.expression);
    for (const word of group.iteration ?? []) yield* childLists(word);
    if (group.condition) yield group.condition;
    yield group.list;
    for (const branch of group.branches ?? []) {
      if (branch.condition) yield branch.condition;
      yield branch.list;
    }
    for (const clause of group.clauses ?? []) {
      for (const pattern of clause.patterns) yield* childLists(pattern);
      yield clause.list;
    }
  }
  let index = 0;
  for (const { afterWords, target, here } of redirects) {
    while (index < afterWords) yield* childLists(words[index++]);
    for (const sub of here?.subs ?? target.subs) yield sub.list;
  }
  while (index < words.length) yield* childLists(words[index++]);
}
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

function ansi(text: string) {
  requireSyntax(/^[ -~]*$/.test(text));
  return text.replace(/\\(x[\da-fA-F]{2}|[0-7]{3}|.)/g, (_, code: string) => {
    if (/^[nt\\'"]$/.test(code)) return code === 'n' ? '\n' : code === 't' ? '\t' : code;
    const byte = code[0] === 'x' ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 8);
    requireSyntax(code.length === 3 && byte > 0 && byte < 128);
    return String.fromCharCode(byte);
  });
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
    function match(re: RegExp) {
      re.lastIndex = i;
      const token = re.exec(s)?.[0] ?? '';
      i += token.length;
      return token;
    }
    function space() { match(/(?:[ \t]|\\\n)*(?:#[^\n]*)?/y); }
    const processAt = (pos: number) => (s[pos] === '<' || s[pos] === '>') && s[joined(pos + 1)] === '(';
    // A process substitution can continue a word. It is not an operator
    // boundary for reserved words, prefix options or a descriptor close.
    function boundary(end: number) {
      const next = joined(end);
      requireSyntax(!processAt(next));
      return next === s.length || /[ \t\n;&|()<>]/.test(s[next]);
    }
    const keyword = (k: string) => at(k) && boundary(endOf(k));
    const takeKeyword = (k: string) => keyword(k) && take(k);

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

    function substitution(depth: number, subs: Word['subs']) {
      const kind = take('$(', '<(', '>('), from = i, outer = pending, enclosing = context;
      pending = [];
      context = { hasHeredoc: false };
      const inner = list(')', depth + 1);
      requireSyntax(!pending.length);
      pending = outer;
      context = enclosing;
      subs.push({ kind, text: s.slice(from, i - 1), list: inner });
      return kind + s.slice(from, i);
    }

    // Only a command substitution reenters the full shell grammar.
    function expression(depth: number, close: string, forHeader = false, subs: Word['subs'] = []): Word {
      charge(8, depth);
      const start = i, parameter = close === '}';
      let separators = 0;
      if (parameter) requireSyntax(match(/[#!]?(?:[a-zA-Z_]\w*(?:\[[\w@*]+\])?|\d+|[@*#?$!-])/y)
        && (at('}') || match(/:?[+=?-]|##?|%%?|\/\/?|,,?|\^\^?|:|@[a-zA-Z](?=})/y)));
      while (!s.startsWith(close, i)) {
        if (match(parameter ? /[^$`\\'"#<>(){}\n]+/y : /[\w \t+*/%<>=?:!~^&|,-]+/y)) continue;
        if (match(/\$(?:[a-zA-Z_]\w*|\d|[@*#?$!-])/y)) continue;
        if (s.startsWith('${', i)) { i += 2; expression(depth + 1, '}', false, subs); }
        else if (s.startsWith('$(', i) && !at('$((')) substitution(depth, subs);
        else if (!parameter && at('(')) { i++; expression(depth + 1, ')', false, subs); }
        else if (forHeader && at(';')) { separators++; i++; }
        else if (!parameter && at('#') && /\d/.test(s[i - 1]) && /\d/.test(s[i + 1])) i++;
        else requireSyntax(false);
      }
      const raw = s.slice(start, i);
      requireSyntax(separators === (forHeader ? 2 : 0) && (parameter || !raw.includes('\n')));
      i += close.length;
      return { raw, value: raw, subs };
    }

    function word(depth: number, mode?: 'body' | 'arrays' | 'prefix' | 'literal'): Word {
      charge(8, depth);
      const body = mode === 'body', start = i, subs: Word['subs'] = [];
      let elements: Word[] | undefined;
      let value = '', quoted = false, braces = false;
      while (i < s.length) {
        i = joined(i);
        if (i === s.length) break;
        const literal = match(body ? /[^$`\\]+/y : quoted ? /[^"$`\\]+/y : /[^ \t\n$`\\'";&|()<>{}[\]]+/y);
        if (literal) { value += literal; continue; }
        const c = s[i], next = s[i + 1];
        const bare = !quoted && !body;
        if (bare && mode === 'arrays' && at('(') && /^[a-zA-Z_]\w*\+?=$/.test(value)) {
          requireSyntax(value === s.slice(start, i));
          const queued = pending.length;
          elements = [];
          i++;
          skipLines(depth);
          while (!at(')')) {
            const element = word(depth + 1);
            const source = element.raw.replace(/\\\n/g, '');
            requireSyntax(!/^(?:[a-zA-Z_]\w*)?\[/.test(source));
            // Bash drops a backslash in an element when it prints a substitution.
            requireSyntax(!context || !source.includes('\\'));
            elements.push(element);
            for (const sub of element.subs) subs.push(sub);
            skipLines(depth);
          }
          i++;
          value = s.slice(start, i);
          requireSyntax(boundary(i) && (!queued || !value.includes('\n')));
          break;
        }
        if (bare && /[ \t\n;&|()<>]/.test(c) && !processAt(i)) break;
        if (c === '\\' && (bare || (next && (body ? '\\$`\n' : '"\\$`\n').includes(next)))) {
          requireSyntax(next !== undefined);
          if (next !== '\n') value += next;
          i += 2;
        } else if (bare && (c === "'" || at("$'"))) {
          const literalQuote = c === "'";
          if (!literalQuote) take("$'");
          const text = match(literalQuote ? /'[^']*'/y : /(?:[^'\\]|\\.)*'/y);
          requireSyntax(text);
          value += literalQuote ? text.slice(1, -1) : ansi(text.slice(0, -1));
        } else if (!body && c === '"') {
          quoted = !quoted;
          i++;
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
        } else if (at('${') || at('$((')) {
          const from = i, before = subs.length, open = take('$((', '${');
          expression(depth + 1, open === '${' ? '}' : '))', false, subs);
          // Bash can reinterpret arithmetic expansion as a command when it recounts parentheses.
          if (open === '$((') for (const sub of subs.slice(before)) requireSyntax(!/[()`\\']/.test(sub.text));
          value += s.slice(from, i);
        } else if (at('$(') || (bare && processAt(i))) {
          requireSyntax(!at('<((') && !at('>(('));
          value += substitution(depth, subs);
        } else {
          requireSyntax(!at('$[') && !(bare && at('$"')));
          if (bare && (c === '{' || c === '}')) braces = true;
          value += s[i++];
        }
      }
      requireSyntax(!quoted && (body || start < i));
      const raw = s.slice(start, i);
      if (!body && mode !== 'literal' && !elements && (braces || raw.includes('{'))) {
        const text = raw.replace(/\\\n/g, '');
        const prefix = mode === 'prefix' || mode === 'arrays';
        if (!prefix || !/^[a-zA-Z_]\w*(?:\[[\w@]+\])?\+?=/.test(text)) checkBraceWord(text, braces);
      }
      return { raw, value, subs, elements };
    }

    function testExpression(depth: number): Word {
      requireSyntax(!pending.length);
      const start = i, subs: Word['subs'] = [];
      const blank = () => requireSyntax(match(/[ \t]+/y));
      function operand(pattern = false) {
        requireSyntax(!at('#') && !at(']]'));
        const w = word(depth + 1, 'literal');
        requireSyntax(!/\\|\]\]|[<>]\(/.test(w.raw));
        if (pattern) requireSyntax(/^(?:[\w.^:/+-]+\$?|\$\w+|'[^']*'|"[^"]*")$/.test(w.raw));
        for (const sub of w.subs) subs.push(sub);
        blank();
        return w;
      }
      // With escapes refused, each recorded substitution accounts for its own raw quotes.
      const quotes = (text: string) => text.split("'").length - 1;
      const plain = (w: Word) => quotes(w.raw) === w.subs.reduce((sum, sub) => sum + quotes(sub.text), 0);
      let level = 0;
      do {
        blank();
        while (keyword('!') || at('(')) {
          if (s[i++] === '(') requireSyntax(++level + depth <= 32);
          blank();
        }
        const unary = match(/-[abcdefghknoprstuvwxzGLNOSR][ \t]+/y);
        const left = operand();
        const op = !unary && match(/(?:==?|!=|=~|[<>]|-(?:eq|ne|lt|le|gt|ge|nt|ot|ef))[ \t]+/y);
        const right = op ? operand(/^[!=]/.test(op)) : undefined;
        // Arithmetic comparisons and variable tests can evaluate a quoted array subscript.
        if (/^-[vR]/.test(unary) || (op && /^-(?:eq|ne|lt|le|gt|ge)/.test(op))) {
          requireSyntax(plain(left) && (!right || plain(right)));
        }
        while (at(')')) { i++; requireSyntax(level-- > 0); blank(); }
      } while (take('&&', '||'));
      const raw = s.slice(start, i);
      requireSyntax(!level && !raw.includes('\n') && takeKeyword(']]'));
      return { raw, value: raw, subs };
    }

    function command(depth: number): Command {
      charge(16, depth);
      const words: Word[] = [], redirects: Redirect[] = [];
      let beforeProgram = true;
      let group: Command['group'];
      const named = takeKeyword('function');
      if (named) space();
      const name = match(named ? /[a-zA-Z_][\w-]*/y : /[a-zA-Z_][\w-]*(?=[ \t]*\([ \t]*\))/y);
      if (name) {
        requireSyntax(boundary(i) && !/^(?:if|then|elif|else|fi|case|esac|for|select|while|until|do|done|in|function|time|coproc)$/.test(name));
        space();
        requireSyntax(match(/\([ \t]*\)/y) || named);
        skipLines(depth);
        const block = command(depth + 1);
        requireSyntax(block.group);
        return { words, redirects, definition: { name, body: block } };
      }
      requireSyntax(!named);
      if (at('((') || keyword('[[')) {
        const kind = take('((', '[[');
        group = { kind, list: [], expression: kind === '((' ? expression(depth + 1, '))') : testExpression(depth) };
      } else if (at('(') || keyword('{')) {
        const kind = s[i++];
        group = { kind, list: list(kind === '(' ? ')' : '}', depth + 1) };
      } else if (takeKeyword('case')) {
        space();
        const subject = word(depth, 'literal');
        skipLines(depth);
        requireSyntax(takeKeyword('in'));
        const clauses: Clause[] = [];
        skipLines(depth);
        while (!keyword('esac')) {
          if (at('(')) { i++; space(); }
          const patterns = [word(depth, 'literal')];
          space();
          while (at('|')) { i++; space(); patterns.push(word(depth, 'literal')); space(); }
          requireSyntax(take(')'));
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
        const arithmetic = kind === 'for' && take('((') ? expression(depth + 1, '))', true) : undefined;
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
        requireSyntax(take(';') || at('\n'));
        skipLines(depth);
        requireSyntax(takeKeyword('do'));
        group = { kind, implicitArgs, iteration: arithmetic ? undefined : iteration, expression: arithmetic, list: list('done', depth + 1) };
      } else if (takeKeyword('if')) {
        const condition = list('then', depth + 1);
        const branches: Branch[] = [];
        group = { kind: 'if', condition, list: list('branch', depth + 1), branches };
        while (takeKeyword('elif')) {
          const test = list('then', depth + 1);
          branches.push({ condition: test, list: list('branch', depth + 1) });
        }
        if (takeKeyword('else')) branches.push({ list: list('fi', depth + 1) });
        else take('fi');
      } else if (keyword('while') || keyword('until')) {
        const kind = take('while', 'until');
        const condition = list('do', depth + 1);
        group = { kind, condition, list: list('done', depth + 1) };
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
            requireSyntax(!/^\{[a-zA-Z_]\w*(?:\[[\s\S]*\])?\}$/.test(raw));
            requireSyntax(op === '>&' || op === '<&' || !/^\d+$/.test(raw));
          }
          const r = { afterWords: words.length, fd: fd || undefined, op, target };
          redirects.push(r);
          if (op === '<<' || op === '<<-') {
            requireSyntax(!target.subs.length && /^(?:[^'"$`\\\n]+|\\\w+|'[^'$\n]*'|"[^"$`\\\n]*")$/.test(target.raw.replace(/\\\n/g, '')));
            if (context) context.hasHeredoc = true;
            pending.push(r);
          }
        } else if (i >= s.length || /[\n;&|()]/.test(s[i])) break;
        else {
          requireSyntax(!group);
          // Bash can print leading redirects after the command in a substitution.
          if (!words.length && redirects.length) requireSyntax(!reserved.some(keyword));
          const w = word(depth, beforeProgram ? (redirects.length ? 'prefix' : 'arrays') : undefined);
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
        if (clause && (at(';;') || at(';&') || keyword('esac')) || branch && ['elif', 'else', 'fi'].some(keyword)) {
          requireSyntax(!needsCommand && (clause || result.length));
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
        // Bash can drop this separator when printing a substitution after a heredoc.
        if (separator === ';') requireSyntax(!at('&') && !context?.hasHeredoc);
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
