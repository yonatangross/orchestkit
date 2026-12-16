/**
 * Walks a shell tree once and reports each command it can see, in order, with
 * its arguments, its redirects and the text on its stdin. A guard says what is
 * dangerous; this says what runs.
 *
 * It follows text that is in the command: -c and eval scripts, substitutions,
 * and heredocs, here-strings, echo, printf and cat that feed a shell. It does
 * not expand variables or open files, so it is a backstop and no boundary.
 */
import { LITERAL_DOLLAR, programOf, readCommand, shellProgram } from './shell-words.js';
import { readTree, type Command, type Pipeline, type Redirect, type Word } from './shell-tree.js';

export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash']);
const MAX_DEPTH = 5;
/**
 * Hard limits for the whole walk, judging included. Work counts characters read, scanned or built,
 * commands visited, texts copied between feeds, and ARG_COST for each argument a guard is given to judge.
 * The largest walk in a sample of 40,770 real commands used 27,867 work, 64 runs and 1.7 ms. docs-facts-ignore: shell command lines of a measured sample, not plugin commands
 */
export interface Limits {
  work: number;
  runs: number;
  /** Milliseconds, read from `now` at every charge, so also after a run is judged. */
  deadline: number;
  now: () => number;
}
export const LIMITS: Limits = { work: 1_048_576, runs: 10_000, deadline: 300, now: () => performance.now() };
const ARG_COST = 64;
/** Options that take a value: the short letters, and the long names. */
const XARGS_VALUED = { short: 'IJRSLnPdEsa', long: ['arg-file', 'delimiter', 'max-args', 'max-chars', 'max-procs', 'process-slot-var'] };
const SU_VALUED = { short: 'cgGsuw', long: ['command', 'session-command', 'group', 'supp-group', 'shell', 'user', 'whitelist-environment'] };
/** Stands for a word that is only known at run time. */
const UNKNOWN = '$_';

export interface Run {
  program: string;
  /** Unquoted words. A `$` that does not expand is LITERAL_DOLLAR. */
  args: string[];
  /** Files that stdout goes to. */
  writes: string[];
}
export interface Sink {
  /** `charge` counts work the guard does to judge the run, against the same limits. */
  run(run: Run, charge: (cost: number) => void): void;
  /** Text that runs, but is not valid for the reader. One linear scan of it is paid for. */
  unreadable(text: string): void;
  /** The walk stopped before the end: nested too deep, too much work, too many runs or too slow. */
  limit(): void;
  /** Around a subshell, so a guard can scope `cd`. */
  enter(): void;
  leave(): void;
}

/** Scripts a program prints or is given, when the command holds their text. */
type Feed = string[];
interface Arg {
  text: string;
  /** Output of the substitution that is the whole word: `$(..)` or `<(..)`. */
  feed?: Feed;
}
interface At {
  stdin: Feed;
  depth: number;
}

class Stop extends Error {}

const plain = (text: string): string => text.replaceAll(LITERAL_DOLLAR, '$');
const textOf = ({ text, feed }: Arg): Feed => feed ?? [plain(text)];

function isStdin(path: string): boolean {
  const name = path.replace(/\/(?:\.?\/)+/g, '/');
  return name === '-' || name === '/dev/stdin' || /^(?:\/dev|\/proc\/(?:self|thread-self))\/fd\/0$/.test(name);
}

const toStdout = ({ fd, op }: Redirect): boolean => (op[0] === '>' && (fd === undefined || Number(fd) === 1)) || op[0] === '&';
const toStdin = ({ fd, op }: Redirect): boolean => op[0] === '<' && (fd === undefined || Number(fd) === 0);

/** What a walk used, for tests and measurement. */
export interface Spent {
  work: number;
  runs: number;
  complete: boolean;
}

export function walkRuns(command: string, sink: Sink, limits: Limits = LIMITS): Spent {
  const spent: Spent = { work: 0, runs: 0, complete: true };
  const end = limits.now() + limits.deadline;
  const charge = (cost: number): void => {
    spent.work += cost;
    if (spent.work > limits.work || limits.now() > end) throw new Stop();
  };

  /** The word without quotes. The tree does not say which `$` is literal, so a word with one is read again. */
  function unquoted(word: Word): string {
    if (!word.value.includes('$')) return word.value;
    charge(word.raw.length);
    const read = readCommand(word.raw);
    const same = read?.length === 1 && read[0].words.length === 1 && plain(read[0].words[0]) === word.value;
    return same ? read[0].words[0] : word.value;
  }

  /** The only place that copies texts between feeds, so that every copy is counted. */
  function join(feeds: Feed[]): Feed {
    const out: Feed = [];
    for (const feed of feeds) {
      charge(feed.length + 1);
      for (const text of feed) out.push(text);
    }
    return out;
  }
  /** A word as the program gets it: what is known of the output replaces a substitution that is the whole word. */
  function expanded(arg: Arg): string {
    const texts = textOf(arg);
    if (texts.length === 0) return UNKNOWN;
    // Counted before the text is built: a feed can hold one long text many times.
    for (const text of texts) charge(text.length + 1);
    return texts.join('\n');
  }

  function script(text: string, at: At): Feed {
    if (at.depth > MAX_DEPTH) {
      spent.complete = false;
      sink.limit();
      return [];
    }
    charge(text.length + 1);
    const tree = readTree(text);
    if (tree.kind === 'ok') return list(tree.list, at);
    // The sink scans the text once more.
    charge(text.length);
    sink.unreadable(text);
    return [];
  }
  const nested = (texts: Feed, at: At): Feed => join(texts.map((text) => script(text, { ...at, depth: at.depth + 1 })));
  function subshell(body: () => Feed): Feed {
    sink.enter();
    const out = body();
    sink.leave();
    return out;
  }

  function list(pipelines: Pipeline[], at: At): Feed {
    const out: Feed[] = [];
    // `exec <<EOF` gives its stdin to the commands after it.
    let stdin = at.stdin;
    for (const { commands } of pipelines) {
      const only = commands[0];
      if (commands.length === 1 && only.words.length === 1 && only.words[0].value === 'exec') stdin = input(only.redirects, stdin, at);
      let feed = stdin;
      for (const item of commands) {
        const run = (): Feed => one(item, { ...at, stdin: feed });
        feed = commands.length > 1 ? subshell(run) : run();
      }
      out.push(feed);
    }
    return join(out);
  }

  /** Runs the substitutions of a word. The result is set when one of them is the whole word. */
  function substitutions(word: Word, at: At): Feed | undefined {
    let whole: Feed | undefined;
    for (const sub of word.subs) {
      const out = subshell(() => list(sub.list, at));
      const bare = sub.kind === '`' ? word.value.length > 1 && word.value.startsWith('`') && word.value.endsWith('`') : word.value === `${sub.kind}${sub.text})`;
      if (bare && word.subs.length === 1) whole = out;
    }
    return whole;
  }

  /** What stdin holds after the redirects. The last one wins. */
  function input(redirects: Redirect[], inherited: Feed, at: At): Feed {
    let stdin = inherited;
    for (const redirect of redirects) {
      const { op, target, here } = redirect;
      if (here) for (const sub of here.subs) subshell(() => list(sub.list, at));
      const feed = here ? undefined : substitutions(target, at);
      if (!toStdin(redirect)) continue;
      // The outer shell removes these backslashes when it expands the body.
      if (here) stdin = [here.expands ? here.text.replace(/\\([$`\\])/g, '$1') : here.text];
      else if (op === '<<<') stdin = feed ?? [plain(unquoted(target))];
      else if (!isStdin(target.value) && target.value !== '0') stdin = feed ?? [];
    }
    return stdin;
  }

  function one(item: Command, at: At): Feed {
    const { words, redirects, definition, group } = item;
    charge(words.length + 1);
    // A definition is read as if it were called here.
    if (definition) return subshell(() => one(definition.body, at));
    const args = words.map((word): Arg => ({ text: unquoted(word), feed: substitutions(word, at) }));
    const stdin = input(redirects, at.stdin, at);
    const files = redirects.filter(toStdout).map(({ target }) => unquoted(target));
    const inner = { ...at, stdin };
    const out = group ? compound(group, inner) : program(args, files, inner);
    if (group && files.length > 0) program([], files, at);
    return files.length > 0 ? [] : out;
  }

  function compound(group: NonNullable<Command['group']>, at: At): Feed {
    if (group.expression) substitutions(group.expression, at);
    for (const word of group.iteration ?? []) substitutions(word, at);
    if (group.kind === '(') return subshell(() => list(group.list, at));
    const out = [list(group.condition ?? [], at), list(group.list, at)];
    for (const branch of group.branches ?? []) out.push(list(branch.condition ?? [], at), list(branch.list, at));
    for (const clause of group.clauses ?? []) {
      for (const pattern of clause.patterns) substitutions(pattern, at);
      out.push(list(clause.list, at));
    }
    return join(out);
  }

  /** Reports the program, then follows what it runs. Returns what it prints, when that is known. */
  function program(words: Arg[], writes: string[], at: At): Feed {
    charge(words.length + 1);
    const { program: name, args: texts } = programOf(words.map((word) => word.text));
    const args = words.slice(words.length - texts.length);
    if (++spent.runs > limits.runs) throw new Stop();
    // Judging costs more than reading: count every argument the guard is given.
    charge((texts.length + writes.length) * ARG_COST);
    sink.run({ program: name, args: texts, writes }, charge);
    if (SHELLS.has(name)) return shell(args, at);
    switch (name) {
      case 'eval':
        return nested([args.map(expanded).join(' ')], at);
      case 'source':
      case '.':
        return args.length > 0 ? nested(isStdin(texts[0]) ? at.stdin : (args[0].feed ?? []), at) : [];
      case 'su':
      case 'runuser':
        return su(args, at);
      case 'xargs':
        return xargs(args, at);
      case 'find':
        return find(args, at);
      case 'echo':
        return echo(args);
      case 'printf':
        return printf(args);
      case 'cat':
        return cat(args, at);
      case 'tee':
        return at.stdin;
      default:
        return [];
    }
  }

  function shell(args: Arg[], at: At): Feed {
    const texts = args.map((arg) => arg.text);
    const { command: inline, scriptFile, operand } = shellProgram(texts);
    const options = texts.slice(0, operand < 0 ? undefined : operand);
    // With -n the shell checks the syntax and runs nothing, unless it is interactive.
    if (options.some((text) => /^-[a-zA-Z]*n/.test(text)) && !options.some((text) => /^-[a-zA-Z]*i/.test(text))) return [];
    const arg = args[operand];
    let scripts = at.stdin;
    if (inline !== null) scripts = arg.feed ?? [plain(inline)];
    else if (scriptFile && !isStdin(arg.text)) scripts = arg.feed ?? [];
    return subshell(() => nested(scripts, inline === null ? { ...at, stdin: [] } : at));
  }

  /** Splits leading options from the rest. With `permute`, options after an operand count too. */
  function splitOptions(args: Arg[], valued: { short: string; long: string[] }, permute: boolean): { values: Map<string, Arg>; rest: Arg[] } {
    const values = new Map<string, Arg>();
    const rest: Arg[] = [];
    let i = 0;
    for (; i < args.length; i++) {
      const { text } = args[i];
      if (text === '--') {
        i++;
        break;
      }
      if (text === '-' || text[0] !== '-') {
        if (!permute) break;
        rest.push(args[i]);
        continue;
      }
      const long = /^--([^=]+)(=?)([\s\S]*)/.exec(text);
      const at = long ? 0 : [...text].findIndex((letter, k) => k > 0 && valued.short.includes(letter));
      const name = long ? long[1] : (text[at] ?? '');
      const value = long ? long[3] : text.slice(at + 1);
      if (long?.[2] || (!long && at > 0 && value)) values.set(name, { text: value });
      else if ((long ? valued.long.includes(name) : at > 0) && args[i + 1]) values.set(name, args[++i]);
    }
    return { values, rest: [...rest, ...args.slice(i)] };
  }

  function su(args: Arg[], at: At): Feed {
    // runuser -u NAME runs its operands. Otherwise they are `-`, a user and the arguments of a shell.
    const direct = splitOptions(args, SU_VALUED, false);
    if (direct.values.has('u') || direct.values.has('user')) return program(direct.rest, [], at);
    const { values, rest } = splitOptions(args, SU_VALUED, true);
    const inline = values.get('c') ?? values.get('command') ?? values.get('session-command');
    if (inline) return subshell(() => nested(textOf(inline), at));
    return shell(rest.slice(rest[0]?.text === '-' ? 2 : 1), at);
  }

  function xargs(args: Arg[], at: At): Feed {
    const { values, rest } = splitOptions(args, XARGS_VALUED, false);
    const token = values.get('I') ?? values.get('J') ?? values.get('replace');
    return child(rest, token?.text ?? '{}', { ...at, stdin: [] });
  }

  function find(args: Arg[], at: At): Feed {
    const out: Feed[] = [];
    for (let i = 0; i < args.length; i++) {
      const action = /^-(?:exec|ok)(dir)?$/.exec(args[i].text);
      if (!action) continue;
      const start = i + 1;
      while (++i < args.length && args[i].text !== ';' && !(args[i].text === '+' && args[i - 1].text === '{}'));
      const run = (): Feed => child(args.slice(start, i), '{}', at);
      out.push(
        subshell(() => {
          // -execdir starts in a directory that only find knows.
          if (action[1]) program([{ text: 'cd' }, { text: UNKNOWN }], [], at);
          return run();
        }),
      );
    }
    return join(out);
  }

  /** A command line that xargs or find completes: `token` becomes a path the text does not hold. */
  function child(words: Arg[], token: string, at: At): Feed {
    if (words.length === 0) return [];
    const filled = words.map((word, i): Arg => {
      if (i === 0 || !token) return word;
      charge(word.text.length);
      if (!word.text.includes(token)) return word;
      return { text: word.text.replaceAll(token, () => UNKNOWN) };
    });
    return program(filled, [], at);
  }

  function echo(args: Arg[]): Feed {
    const from = args.findIndex((arg) => !/^-[neE]+$/.test(arg.text));
    if (from < 0) return [];
    // sh and zsh turn \n into a line break without -e.
    return [args.slice(from).map(expanded).join(' ').replaceAll('\\n', '\n')];
  }

  function printf(args: Arg[]): Feed {
    const [format, ...values] = (args[0]?.text === '--' ? args.slice(1) : args).map(expanded);
    if (format === undefined) return [];
    const lines: string[] = [];
    let next = 0;
    do {
      const before = next;
      const line = format.replace(/%(%|[-+ #0-9.*]*[a-zA-Z])/g, (_, kind: string) => (kind === '%' ? '%' : (values[next++] ?? '')));
      charge(line.length + 1);
      lines.push(line);
      if (next === before) break;
    } while (next < values.length);
    return [lines.join('').replaceAll('\\n', '\n')];
  }

  function cat(args: Arg[], at: At): Feed {
    const files = args.filter((arg) => arg.text === '-' || !arg.text.startsWith('-'));
    return files.length === 0 ? at.stdin : join(files.map((file) => (isStdin(file.text) ? at.stdin : (file.feed ?? []))));
  }

  try {
    script(command, { stdin: [], depth: 0 });
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    spent.complete = false;
    sink.limit();
  }
  return spent;
}
