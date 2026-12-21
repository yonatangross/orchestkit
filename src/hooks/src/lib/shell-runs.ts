/**
 * Walks a shell tree once and reports each command it can see, in order, with
 * its arguments, its redirects and the text on its stdin. A guard says what is
 * dangerous; this says what runs.
 *
 * It follows text that is in the command: -c and eval scripts, substitutions,
 * and heredocs, here-strings, echo, printf and cat that feed a shell. It does
 * not expand variables or open files, so it is a backstop and no boundary.
 * Each run also says where its output goes, as far as the command shows it.
 */
import { asWritten as plain, LITERAL_DOLLAR, programOf, readCommand, readings, shellProgram } from './shell-words.js';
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
  /** The combined guard must distinguish a timeout from a work or depth limit. */
  onTimeout?: () => never;
}
// Prefer this thread. The runner is a dedicated process on older Node versions.
// Both clocks count microseconds of user and kernel CPU, excluding descheduling.
function cpuMs(): number {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (user + system) / 1000;
}
export const LIMITS: Limits = { work: 1_048_576, runs: 10_000, deadline: 300, now: cpuMs };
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
  /** Where stdout goes past `writes`: the pipelines, files and substitutions around this run. */
  output: Output;
  /** `command -v` or `-V` before the program: it is looked up, not run. */
  lookup: boolean;
  /**
   * Text the shell expands onto this run's stdin from its own redirects: here-strings and unquoted heredoc
   * bodies, with a literal `$` as LITERAL_DOLLAR. A printer such as cat prints the values of their references.
   */
  here: string[];
}
export interface Output {
  /**
   * Programs later in the pipelines the output goes through, nearest first, then those of enclosing commands.
   * Read on demand and charged per name, so a long pipeline costs only what a guard reads of it.
   */
  into(): Iterable<string>;
  /** Files that stdout of an enclosing command or group goes to. */
  files: string[];
  /** The output becomes text in the command: inside `$(..)`, backticks or `<(..)`. */
  captured: boolean;
}
export interface Sink {
  /** `charge` counts work the guard does to judge the run, against the same limits. */
  run(run: Run, charge: (cost: number) => void): void;
  /**
   * Text that runs, but is not valid for the reader. One linear scan of it is paid for. `output` says where
   * what it prints goes, as for a run.
   */
  unreadable(text: string, output: Output): void;
  /**
   * A shell runs text that may come from the command but is not shown in it: a heredoc, here-string or echo
   * that another program may have rewritten, or, once the command has given any heredoc or here-string, a file
   * or the output of a program that is not followed. Only the extended reading reports it.
   */
  derived?(): void;
  /** The walk stopped before the end: nested too deep, too much work, too many runs or too slow. */
  limit(): void;
  /** Around a subshell, so a guard can scope `cd`. */
  enter(): void;
  leave(): void;
}

// A script carries its own second reading. Equal written text need not have the same live dollars.
interface Script {
  written: string;
  second?: string;
}
const DERIVED = Symbol('unread input');
type Feed = (Script | typeof DERIVED)[];
interface Arg {
  text: string;
  /** Output of the substitution that is the whole word: `$(..)` or `<(..)`. */
  feed?: Feed;
}
interface At {
  stdin: Feed;
  depth: number;
  output: Where;
}
/** The stages after one in a pipeline, and the pipeline around the command that holds it. */
interface Pipe {
  commands: Command[];
  next: number;
  outer: Pipe | null;
}
/** Where a command's stdout goes, as Output before the names of later stages are read. */
interface Where {
  pipe: Pipe | null;
  files: string[];
  captured: boolean;
}
const SCREEN: Where = { pipe: null, files: [], captured: false };
const CAPTURED: Where = { pipe: null, files: [], captured: true };

/** With -n a shell reads its script and runs none of it, unless it is interactive (-i). */
export function syntaxOnly(options: string[]): boolean {
  return options.some((text) => /^-[a-zA-Z]*n/.test(text)) && !options.some((text) => /^-[a-zA-Z]*i/.test(text));
}

/** Thrown by a charge that goes past a limit. */
export class Stop extends Error {}

/** A charge against the limits, which throws Stop past one of them, and what was spent so far. */
export function meter(limits: Limits): { charge: (cost: number) => void; spent: Spent } {
  const spent: Spent = { work: 0, runs: 0, complete: true };
  const end = limits.now() + limits.deadline;
  return {
    spent,
    charge(cost) {
      spent.work += cost;
      if (limits.now() >= end) {
        limits.onTimeout?.();
        throw new Stop();
      }
      if (spent.work > limits.work) throw new Stop();
    },
  };
}

/**
 * Whether the extended reading can differ from the first one. It needs a redirect, a pipe or a live expansion.
 * Without one, no text reaches a file, a `>(..)` or another program's stdin, and no script holds an expanded value.
 * For the guards that judge runs. The deferral also scans what the extended walk cannot read, so it always walks.
 */
export const canExtend = (command: string): boolean => /[<>|$]/.test(command);

/** An unquoted heredoc body as the shell expands it: `\$` is a literal dollar, `\\` and a backslashed backtick lose the backslash. */
const liveBody = (body: string): string => body.replace(/\\([$`\\])/g, (_, c: string) => (c === '$' ? LITERAL_DOLLAR : c));

function isStdin(path: string): boolean {
  const name = path.replace(/\/(?:\.?\/)+/g, '/');
  return name === '-' || name === '/dev/stdin' || /^(?:\/dev|\/proc\/(?:self|thread-self))\/fd\/0$/.test(name);
}

const toStdout = ({ fd, op }: Redirect): boolean => (op[0] === '>' && (fd === undefined || Number(fd) === 1)) || op[0] === '&';
const toStdin = ({ fd, op }: Redirect): boolean => op[0] === '<' && (fd === undefined || Number(fd) === 0);

/** `exec` with nothing to run, alone or behind assignments and the words that keep it a builtin. */
const isBareExec = (words: string[]): boolean =>
  words.includes('exec') && words.every((word) => /^(?:[A-Za-z_]\w*\+?=[\s\S]*|command|builtin|exec|--|-[cl]+)$/.test(word));
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** What a walk used, for tests and measurement. */
export interface Spent {
  work: number;
  runs: number;
  complete: boolean;
}

/**
 * Walks the command in one of two readings. The first takes text as it is written. The `extended` one also takes
 * the values the outer shell puts in a script, the text written to `>(..)` and to files, and reports text that
 * reaches a shell unread (`derived`). A guard runs the first, then the extended one, and keeps the stricter
 * verdict: the extended reading can lose a text the first one finds, so it never stands alone. Each walk has the
 * whole of `limits` to itself. The first reading must spend what it spent before there was a second one, to the
 * unit, or it stops sooner and a deny becomes an ask: every step of the extended one is behind `extended`, and
 * __tests__/lib/shell-runs-first-reading.test.ts pins the work of the first.
 */
export function walkRuns(command: string, sink: Sink, limits: Limits = LIMITS, extended = false): Spent {
  const { charge, spent } = meter(limits);
  /** The command has given a heredoc or a here-string, to any descriptor: it may be in a file by now. */
  let hereSeen = false;
  /** `exec` replaced stdin. Inside a group or a condition that outlasts the list it is in, so a later shell may read it. */
  let execStdin = false;
  /** What the command wrote to each file, by the last part of its path. */
  const written = new Map<string, Feed>();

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
  /** The text as written, with its second reading kept for when a shell runs it. */
  function scriptOf(text: string): Script {
    if (!extended) return { written: plain(text) };
    const [written, second] = readings(text, charge);
    return { written, second };
  }
  /** The output of a program that is not followed. */
  const unfollowed = (at: At): Feed => (extended && (hereSeen || at.stdin.length > 0) ? [DERIVED] : []);

  /** A word before its quotes and dollars are settled: what is known of the output replaces a substitution that is the whole word. */
  function expanded({ text, feed }: Arg): string {
    // What is known is kept beside DERIVED: the caller passes DERIVED on (`unread`).
    const texts = feed ? feed.filter((item) => item !== DERIVED).map((item) => item.written) : [text];
    if (texts.length === 0) return UNKNOWN;
    // Counted before the text is built: a feed can hold one long text many times.
    for (const text of texts) charge(text.length + 1);
    return texts.join('\n');
  }

  /** DERIVED when a word holds output that is not fully known. */
  const unread = (args: Arg[]): Feed => (args.some(({ feed }) => feed?.includes(DERIVED)) ? [DERIVED] : []);

  function script(item: Script | typeof DERIVED, at: At): Feed {
    if (at.depth > MAX_DEPTH) {
      spent.complete = false;
      sink.limit();
      return [];
    }
    if (item === DERIVED) {
      sink.derived?.();
      return [DERIVED];
    }
    const text = item.written;
    charge(text.length + 1);
    const tree = readTree(text);
    if (tree.kind === 'ok') return list(tree.list, at);
    // The sink scans the text once more.
    charge(text.length);
    const { pipe, files, captured } = at.output;
    sink.unreadable(text, { into: () => later(pipe), files, captured });
    return unfollowed(at);
  }
  function nested(texts: Feed, at: At): Feed {
    const inner = { ...at, depth: at.depth + 1 };
    return join(
      texts.map((item) => {
        const out = script(item, inner);
        // Both readings are judged. The second is in a subshell, so its `cd` does not count twice.
        const second = item === DERIVED ? undefined : item.second;
        return second === undefined ? out : join([out, subshell(() => script({ written: second }, inner))]);
      }),
    );
  }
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
      const bare = extended ? isBareExec(only.words.map((word) => word.value)) : only.words.length === 1 && only.words[0].value === 'exec';
      if (commands.length === 1 && bare) {
        stdin = input(only.redirects, stdin, at);
        if (stdin.length > 0) execStdin = true;
      }
      let feed = stdin;
      for (const [i, item] of commands.entries()) {
        const output = i + 1 < commands.length ? { ...at.output, pipe: { commands, next: i + 1, outer: at.output.pipe } } : at.output;
        const run = (): Feed => one(item, { ...at, stdin: feed, output });
        feed = commands.length > 1 ? subshell(run) : run();
      }
      out.push(feed);
    }
    return join(out);
  }

  /** The program a stage runs. A group or a definition is named by its kind, never a program. */
  function nameOf(item: Command): string {
    charge(item.words.length + 1);
    if (item.group) return item.group.kind;
    if (item.definition) return '()';
    return programOf(item.words.map((word) => word.value)).program;
  }
  function* later(pipe: Pipe | null): Generator<string> {
    for (let at = pipe; at; at = at.outer) for (let i = at.next; i < at.commands.length; i++) yield nameOf(at.commands[i]);
  }

  /** Runs what `>(..)` in a word holds, with `stdin` as the text written to it. */
  function writers(word: Word, stdin: Feed, at: At): void {
    for (const sub of word.subs) if (sub.kind === '>(') subshell(() => list(sub.list, { ...at, stdin }));
  }

  /** Runs the substitutions of a word, but for `>(..)` when the caller runs its writers. The result is set when one of them is the whole word. */
  function substitutions(word: Word, at: At, writersLater = false): Feed | undefined {
    let whole: Feed | undefined;
    for (const sub of word.subs) {
      if (writersLater && sub.kind === '>(') continue;
      // `>(..)` writes where the command around it writes. The others become text in the command.
      const output = sub.kind === '>(' ? at.output : CAPTURED;
      const out = subshell(() => list(sub.list, { ...at, output }));
      const bare = sub.kind === '`' ? word.value.length > 1 && word.value.startsWith('`') && word.value.endsWith('`') : word.value === `${sub.kind}${sub.text})`;
      if (bare && word.subs.length === 1) whole = out;
    }
    return whole;
  }

  /** A file, or a descriptor other than stdin: its text is not read, and the command may have put it there. */
  function fromFile(path: string): Feed {
    if (!extended) return [];
    const known = written.get(baseName(path)) ?? [];
    return hereSeen ? join([known, [DERIVED]]) : known;
  }
  /**
   * A file run or sourced by name. It reads that file and not stdin, so only a file the command wrote matters, or
   * a name that is not known.
   */
  function namedFile(path: string): Feed {
    if (!extended) return [];
    return written.get(baseName(path)) ?? (hereSeen && /[$`*?[]/.test(path) ? [DERIVED] : []);
  }
  function writeTo(path: string, feed: Feed): void {
    if (extended && feed.length > 0) written.set(baseName(path), join([written.get(baseName(path)) ?? [], feed]));
  }
  /** An expansion after an earlier heredoc may hold its text: `read x <<EOF`, then `cat <<< "$x"`. */
  const mayHold = (text: string, seen: boolean): Feed => (extended && seen && /[$`]/.test(text) ? [DERIVED] : []);

  /** What stdin holds after the redirects. The last one wins. */
  function input(redirects: Redirect[], inherited: Feed, at: At): Feed {
    let stdin = inherited;
    for (const redirect of redirects) {
      const { op, target, here } = redirect;
      const earlier = hereSeen;
      if (here || op === '<<<') hereSeen = true;
      if (here) for (const sub of here.subs) subshell(() => list(sub.list, { ...at, output: CAPTURED }));
      const feed = here ? undefined : substitutions(target, at, extended);
      if (!toStdin(redirect)) continue;
      // The outer shell expands the body: `\$` is a literal dollar, and the live references are replaced by values.
      if (here) stdin = here.expands ? [scriptOf(liveBody(here.text)), ...mayHold(here.text, earlier)] : [{ written: here.text }];
      else if (op === '<<<') {
        if (feed) stdin = feed;
        else {
          const text = unquoted(target);
          stdin = [scriptOf(text), ...mayHold(text, earlier)];
        }
      }
      else if (!isStdin(target.value) && target.value !== '0') stdin = feed ?? fromFile(target.value);
    }
    return stdin;
  }

  function one(item: Command, at: At): Feed {
    const { words, redirects, definition, group } = item;
    charge(words.length + 1);
    // A definition is read as if it were called here.
    if (definition) return subshell(() => one(definition.body, at));
    const args = words.map((word): Arg => ({ text: unquoted(word), feed: substitutions(word, at, extended) }));
    const stdin = input(redirects, at.stdin, at);
    const files = redirects.filter(toStdout).map(({ target }) => unquoted(target));
    if (files.length > 0) charge(files.length + at.output.files.length);
    const inner = { ...at, stdin, output: files.length > 0 ? { ...at.output, files: [...files, ...at.output.files] } : at.output };
    const out = group ? compound(group, inner) : program(args, files, inner, extended ? hereTexts(redirects) : []);
    if (group && files.length > 0) program([], files, at);
    if (!extended) return files.length > 0 ? [] : out;
    for (const file of files) writeTo(file, out);
    // A command may copy its stdin into a `>(..)` argument, as tee does. A redirect into one carries its output.
    for (const word of words) writers(word, stdin, at);
    for (const redirect of redirects) if (!redirect.here) writers(redirect.target, toStdout(redirect) ? out : unfollowed(inner), at);
    if (files.length === 0) return out;
    // Sent to a file, nothing is left for a pipe. /dev/stdout, `>&2` (with `2>&1`) and `>(..)` may still reach it.
    return files.some((file) => /^\d+$|dev\/|\/fd\/|[$(]/.test(file)) ? unfollowed(inner) : [];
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

  /** The texts the shell expands onto stdin from these redirects, for Run.here. */
  function hereTexts(redirects: Redirect[]): string[] {
    const texts: string[] = [];
    for (const redirect of redirects) {
      if (!toStdin(redirect)) continue;
      if (redirect.here?.expands) texts.push(liveBody(redirect.here.text));
      else if (redirect.op === '<<<') texts.push(unquoted(redirect.target));
    }
    for (const text of texts) charge(text.length + 1);
    return texts;
  }

  /** Reports the program, then follows what it runs. Returns what it prints, when that is known. */
  function program(words: Arg[], writes: string[], at: At, here: string[] = []): Feed {
    charge(words.length + 1);
    const { program: name, args: texts } = programOf(words.map((word) => word.text));
    const args = words.slice(words.length - texts.length);
    if (++spent.runs > limits.runs) throw new Stop();
    // Judging costs more than reading: count every argument the guard is given.
    charge((texts.length + writes.length + at.output.files.length) * ARG_COST);
    const skipped = words.slice(0, Math.max(0, words.length - texts.length - 1)).map((word) => word.text);
    const command = skipped.indexOf('command');
    const lookup = command >= 0 && skipped.slice(command + 1).some((text) => /^-[A-Za-z]*[vV][A-Za-z]*$/.test(text));
    const { pipe, files, captured } = at.output;
    sink.run({ program: name, args: texts, writes, output: { into: () => later(pipe), files, captured }, lookup, here }, charge);
    if (SHELLS.has(name)) return shell(args, at);
    switch (name) {
      case 'eval':
        return nested([scriptOf(args.map(expanded).join(' ')), ...unread(args)], at);
      case 'source':
      case '.':
        return args.length > 0 ? nested(isStdin(texts[0]) ? at.stdin : (args[0].feed ?? namedFile(texts[0])), at) : [];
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
        for (const text of texts) if (!text.startsWith('-')) writeTo(text, at.stdin);
        return at.stdin;
      case '':
        // zsh copies stdin where a command is only redirects. Bash prints nothing.
        return extended ? at.stdin : [];
      default:
        return unfollowed(at);
    }
  }

  function shell(args: Arg[], at: At): Feed {
    const texts = args.map((arg) => arg.text);
    const { command: inline, scriptFile, operand } = shellProgram(texts);
    if (syntaxOnly(texts.slice(0, operand < 0 ? undefined : operand))) return [];
    const arg = args[operand];
    let scripts: Feed = extended && at.stdin.length === 0 && execStdin ? [DERIVED] : at.stdin;
    if (inline !== null) scripts = arg.feed ?? [scriptOf(inline)];
    else if (scriptFile && !isStdin(arg.text)) scripts = arg.feed ?? namedFile(arg.text);
    const run = (): Feed => nested(scripts, inline === null ? { ...at, stdin: [] } : at);
    // A script file may print what it reads on stdin.
    if (extended && inline === null && scriptFile) return subshell(() => join([run(), unfollowed(at)]));
    return subshell(run);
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
    if (inline) return subshell(() => nested(inline.feed ?? [scriptOf(inline.text)], at));
    return shell(rest.slice(rest[0]?.text === '-' ? 2 : 1), at);
  }

  function xargs(args: Arg[], at: At): Feed {
    const { values, rest } = splitOptions(args, XARGS_VALUED, false);
    const token = values.get('I') ?? values.get('J') ?? values.get('replace');
    const out = child(rest, token?.text ?? '{}', { ...at, stdin: [] });
    return extended ? join([out, unfollowed(at)]) : out;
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

  /** Printed text. A variable in it (`while read l; do echo "$l"`) may hold text of a heredoc. */
  function printed(text: string, args: Arg[]): Feed {
    const rest = mayHold(text, hereSeen);
    return [scriptOf(text.replaceAll('\\n', '\n')), ...(rest.length > 0 ? rest : unread(args))];
  }

  function echo(args: Arg[]): Feed {
    const from = args.findIndex((arg) => !/^-[neE]+$/.test(arg.text));
    if (from < 0) return [];
    // sh and zsh turn \n into a line break without -e.
    return printed(args.slice(from).map(expanded).join(' '), args);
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
    return printed(lines.join(''), args);
  }

  function cat(args: Arg[], at: At): Feed {
    const files = args.filter((arg) => arg.text === '-' || !arg.text.startsWith('-'));
    return files.length === 0 ? at.stdin : join(files.map((file) => (isStdin(file.text) ? at.stdin : (file.feed ?? fromFile(file.text)))));
  }

  try {
    script({ written: command }, { stdin: [], depth: 0, output: SCREEN });
    // A final sink callback can consume the rest of the deadline without
    // visiting another word. Check the clock without changing the work count.
    charge(0);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    spent.complete = false;
    sink.limit();
  }
  return spent;
}
