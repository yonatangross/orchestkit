/** Bounded Bash subset. No expansion or command execution. */
export interface Word {
  raw: string;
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
export interface Pipeline { commands: Command[]; pipes: string[]; separator: string }
export type ShellTree = { kind: 'ok'; list: Pipeline[] } | { kind: 'unreadable' };

function requireSyntax(ok: unknown): asserts ok {
  if (!ok) throw new SyntaxError();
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
    let pending: Redirect[] = [];
    const at = (text: string) => s.startsWith(text, i);
    const match = (re: RegExp) => {
      re.lastIndex = i;
      const text = re.exec(s)?.[0] ?? '';
      i += text.length;
      return text;
    };
    const space = () => match(/(?:[ \t]|\\\n)*(?:#[^\n]*)?/y);
    const keyword = (k: string) => at(k) && !/[^ \t\n;&|()<>]/.test(s[i + k.length] ?? '');
    const processSub = () => at('<(') || at('>(');

    // Groups share the enclosing line's queue. Substitutions start their own.
    function newline(depth: number) {
      i++;
      for (const r of pending) {
        const lines: string[] = [];
        for (;;) {
          requireSyntax(i < s.length);
          const nl = s.indexOf('\n', i);
          let line = s.slice(i, nl < 0 ? s.length : nl);
          i += line.length + Number(nl >= 0);
          if (r.op === '<<-') line = line.replace(/^\t+/, '');
          if (line === r.target.value) break;
          lines.push(`${line}\n`);
        }
        const text = lines.join('');
        const expands = r.target.raw === r.target.value;
        const subs = expands ? reader(text, depth).word(depth, true).subs : [];
        r.here = { text, expands, subs };
      }
      pending = [];
    }

    function word(depth: number, body = false): Word {
      charge(8, depth);
      const start = i;
      const subs: Word['subs'] = [];
      let value = '', quoted = false;
      while (i < s.length) {
        const c = s[i], next = s[i + 1];
        const bare = !quoted && !body;
        if (bare && /[ \t\n;&|()<>]/.test(c) && !processSub()) break;
        if (c === '\\' && (bare || (next && (body ? '\\$`\n' : '"\\$`\n').includes(next)))) {
          requireSyntax(next !== undefined);
          if (next !== '\n') value += next;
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
            if (s[i] === '\\' && /[\\$`]/.test(s[i + 1])) i++;
            text += s[i++];
          }
          requireSyntax(s[i++] === '`');
          subs.push({ kind: c, text, list: reader(text, depth + 1).script() });
          value += s.slice(from, i);
        } else if (at('$(') || (bare && processSub())) {
          requireSyntax(!at('$(('));
          const from = i, outer = pending;
          pending = [];
          i += 2;
          const inner = list(')', depth + 1);
          requireSyntax(!pending.length);
          pending = outer;
          subs.push({ kind: `${c}(`, text: s.slice(from + 2, i - 1), list: inner });
          value += s.slice(from, i);
        } else {
          requireSyntax(!at('${') && !(bare && c === '$' && (next === "'" || next === '"')));
          value += s[i++];
        }
      }
      requireSyntax(!quoted && (body || start < i));
      return { raw: s.slice(start, i), value, subs };
    }

    function command(depth: number): Command {
      charge(16, depth);
      const words: Word[] = [], redirects: Redirect[] = [];
      let group: Command['group'];
      if (at('(') || keyword('{')) {
        requireSyntax(!at('(('));
        const kind = s[i++];
        group = { kind, list: list(kind === '(' ? ')' : '}', depth + 1) };
      } else if (keyword('for')) {
        i += 3;
        space();
        const iteration = [word(depth)];
        requireSyntax(/^[a-zA-Z_]\w*$/.test(iteration[0].raw));
        space();
        if (keyword('in')) {
          i += 2;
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
        i += 2;
        group = { kind: 'for', iteration, list: list('done', depth + 1) };
      } else if (keyword('while') || keyword('until') || keyword('if')) {
        const kind = match(/while|until|if/y);
        const condition = list(kind === 'if' ? 'then' : 'do', depth + 1);
        group = { kind, condition, list: list(kind === 'if' ? 'fi' : 'done', depth + 1) };
      } else {
        requireSyntax(!['}', 'do', 'done', 'then', 'else', 'elif', 'fi', 'select', 'case', 'esac', '[['].some(keyword));
      }
      for (;;) {
        space();
        const fd = match(/\d+(?=[<>](?!\())/y);
        const op = processSub() ? '' : match(/&>>?|<<<|<<-?|[<>]&|<>|>>|>\||[<>]/y);
        if (op) {
          space();
          const target = word(depth);
          const r = { afterWords: words.length, fd: fd || undefined, op, target };
          redirects.push(r);
          if (op === '<<' || op === '<<-') {
            requireSyntax(!target.subs.length);
            pending.push(r);
          }
        } else if (i >= s.length || /[\n;&|()]/.test(s[i])) break;
        else {
          requireSyntax(!group);
          words.push(word(depth));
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
        const closed = close === ')' ? at(')') : keyword(close);
        if (close ? closed : i === s.length) {
          requireSyntax(!needsCommand && (!close || result.length));
          i += close.length;
          return result;
        }
        const commands = [command(depth)], pipes: string[] = [];
        while (at('|') && !at('||')) {
          pipes.push(match(/\|&?/y));
          skipLines(depth);
          commands.push(command(depth));
        }
        const separator = match(/&&|\|\||[;&]/y);
        needsCommand = separator.length === 2;
        requireSyntax(separator || at('\n') || i === s.length || (close === ')' && at(')')));
        result.push({ commands, pipes, separator: separator || (at('\n') ? '\n' : '') });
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
