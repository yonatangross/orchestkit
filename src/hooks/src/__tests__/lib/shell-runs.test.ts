import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { expectUnderMs } from '../helpers/speed-limit.js';
import { LIMITS, walkRuns, type Sink } from '../../lib/shell-runs.js';
import { readCommand } from '../../lib/shell-words.js';

/** Everything the walk reports, as one line per event. */
function events(command: string): string[] {
  const out: string[] = [];
  walkRuns(command, {
    run: ({ program, args, writes }) => out.push([program, ...args, ...writes.map((file) => `>${file}`)].join(' ').replaceAll('\u0000', '\\$')),
    unreadable: () => out.push('unreadable'),
    limit: () => out.push('limit'),
    enter: () => out.push('('),
    leave: () => out.push(')'),
  });
  return out;
}
const runs = (command: string): string[] => events(command).filter((event) => event !== '(' && event !== ')');

describe('walkRuns reports what runs', () => {
  it('keeps a literal dollar followed by derived in a command argument', () => {
    expect(runs("eval '$derived'")).toEqual(['eval \\$derived', '$derived']);
  });

  it('keeps each expansion with its own input even when the written scripts match', () => {
    const inputs: string[][] = [];
    const command = `{ echo "show '$A' '\\$B'"; echo "show '\\$A' '$B'"; } | sh`;
    walkRuns(command, {
      run: ({ program, args }) => { if (program === 'show') inputs.push(args); },
      unreadable: () => { throw new Error('unexpected refusal'); },
      enter() {}, leave() {}, limit() {},
    }, LIMITS, true);
    expect(inputs).toEqual([
      ['\0A', '\0B'], ['$A', '\0B'],
      ['\0A', '\0B'], ['\0A', '$B'],
    ]);
  });

  it.each<[string, string[]]>([
    ['a one && b two | c', ['a one', 'b two', 'c']],
    ['sudo -u x a "b c"', ['a b c']],
    ["echo '$HOME' $HOME", ['echo \\$HOME $HOME']],
    ['a > out 2> err', ['a >out']],
    ['{ a; } > out', ['a', ' >out']],
    ['a "$(b c)"', ['b c', 'a $(b c)']],
    ['if a; then b; elif c; then d; else e; fi', ['a', 'b', 'c', 'd', 'e']],
    ['case x in y) a;; *) b;; esac', ['a', 'b']],
    ['f() { a; }', ['a']],
    ['cat <<E | bash\na\nE', ['cat', 'bash', 'a']],
    ["cat <<'E'\n$(a)\nE", ['cat']],
    ['cat <<E\n$(a)\nE', ['a', 'cat']],
    ["bash -c 'a' <<< 'b'", ['bash -c a', 'a']],
    ["bash -c 'sh' <<< 'a'", ['bash -c sh', 'sh', 'a']],
    ['bash -n <<< a', ['bash -n']],
    ['bash file <<< a', ['bash file']],
    ["printf '%s\\n' 'a 1' b | sh", ['printf %s\\n a 1 b', 'sh', 'a 1', 'b']],
    ['bash -c "$(cat <<E\na\nE\n)"', ['cat', 'bash -c $(cat <<E\na\nE\n)', 'a']],
    ['find d -exec a {} \\; -exec b \\;', ['find d -exec a {} ; -exec b ;', 'a $_', 'b']],
    ['find d -execdir a +', ['find d -execdir a +', 'cd $_', 'a +']],
    ['xargs -I % a x/%', ['xargs -I % a x/%', 'a x/$_']],
    ['for i in "$(a)"; do b; done', ['a', 'b']],
    ['case "$(a)" in x) b;; esac', ['a', 'b']],
    ['[[ -n "$(a)" ]]', ['a']],
    ['case x in "$(a)") b;; esac', ['a', 'b']],
    ['b > "$(a)"', ['a', 'b >$(a)']],
    ["eval 'a' b", ['eval a b', 'a b']],
    ['eval "$(echo a)" b', ['echo a', 'eval $(echo a) b', 'a b']],
    ['bash <<E\na \\$b\nE', ['bash', 'a $b']],
    ["echo 'a\\nb' | sh", ['echo a\\nb', 'sh', 'a', 'b']],
    ['printf \'%s\\n\' "$(echo \'a b\')" | sh', ['echo a b', 'printf %s\\n $(echo \'a b\')', 'sh', 'a b']],
    ['printf \'a %s/b\' "$(c)" | sh', ['c', 'printf a %s/b $(c)', 'sh', 'a $_/b']],
    ['echo a "$(c)" | sh', ['c', 'echo a $(c)', 'sh', 'a $_']],
    ['printf "$(echo a)" | sh', ['echo a', 'printf $(echo a)', 'sh', 'a']],
    ["echo $'\\q'", ['unreadable']],
    ["bash -c \"echo 'x\"", ["bash -c echo 'x", 'unreadable']],
  ])('%j', (command, expected) => {
    expect(runs(command)).toEqual(expected);
  });

  it.each([
    "su - me -c 'a b'",
    "su -c 'a b' me",
    "su me -c'a b'",
    "su -lc 'a b' me",
    "su --command 'a b' me",
    "su --command='a b' me",
    "su -s /bin/sh -c 'a b' me",
    "runuser me -c 'a b'",
    "runuser --session-command='a b' me",
    'runuser -u me -- a b',
    'runuser -ume -- a b',
    'runuser --user me -- a b',
    'runuser --user=me -- a b',
    "su me <<< 'a b'",
    "su - <<< 'a b'",
    "su - me -- -c 'a b'",
    'xargs a b',
    'xargs -0 -n 1 a b',
    'xargs -0n 1 a b',
    'xargs -0n1 a b',
    'xargs -rP 4 -- a b',
    'xargs --max-procs 2 a b',
    'xargs --max-procs=2 --null a b',
    'xargs --arg-file list --delimiter , a b',
    // GNU xargs takes these values only when they are attached, so the next word is the program.
    'xargs --max-lines a b',
    'xargs --max-lines=1 a b',
    'xargs --eof a b',
    'xargs -e a b',
    'runuser -u me a b',
    'runuser --user=me a b',
  ])('finds the command of %j', (command) => {
    expect(runs(command).at(-1)).toBe('a b');
  });

  it('runs the operands of runuser -u, flags included', () => {
    expect(runs('runuser -u me a -rf b').at(-1)).toBe('a -rf b');
  });

  it.each(['xargs -I % a x/%', 'xargs -I% a x/%', 'xargs -0I % a x/%', 'xargs -J % a x/%', 'xargs --replace=% a x/%', 'xargs -i a x/{}', 'xargs --replace a x/{}'])('marks the path that %j supplies', (command) => {
    expect(runs(command).at(-1)).toBe('a x/$_');
  });

  it('scopes a subshell and a pipeline stage, and not a brace group or eval', () => {
    expect(events('(a)')).toEqual(['(', 'a', ')']);
    expect(events('a | b')).toEqual(['(', 'a', ')', '(', 'b', ')']);
    expect(events('{ a; }')).toEqual(['a']);
    expect(events("eval 'a'")).toEqual(['eval a', 'a']);
    expect(events('f() { a; }')).toEqual(['(', 'a', ')']);
  });
});

describe('walkRuns has hard limits', () => {
  const quiet: Sink = { run() {}, unreadable() {}, limit() {}, enter() {}, leave() {} };
  const copies = (stages: number, body: string): string => `cat <<'E' | ${Array(stages).fill('cat - -').join(' | ')} | bash\n${body}\nE`;

  it('counts runs and stops past the cap', () => {
    expect(walkRuns('a; b; c', quiet, { ...LIMITS, runs: 3 })).toMatchObject({ runs: 3, complete: true });
    expect(walkRuns('a; b; c; d', quiet, { ...LIMITS, runs: 3 })).toMatchObject({ complete: false });
    expect(runs(copies(16, 'a;'.repeat(1_000))).at(-1)).toBe('limit');
  });

  it('counts each argument a guard judges and stops past the work cap', () => {
    expect(walkRuns('a b c', quiet).work).toBeGreaterThan(2 * 64);
    expect(walkRuns('a b c', quiet, { ...LIMITS, work: 100 }).complete).toBe(false);
    // One copy of 1,000 operands is judged; copies past the cap are not, whatever the number of stages.
    for (const stages of [4, 8, 16]) {
      const spent = walkRuns(copies(stages, `rm -rf ${'a '.repeat(1_000)}`), quiet);
      expect(spent.complete).toBe(false);
      expect(spent.runs).toBeLessThan(40);
    }
  });

  it('checks CPU spent in the last unreadable callback before returning a completed walk', () => {
    let clock = 0;
    const sink = { ...quiet, unreadable() { clock += LIMITS.deadline + 1; } };
    const result = walkRuns("echo $'\\q'", sink, { ...LIMITS, now: () => clock });
    expect(clock).toBeGreaterThan(0);
    expect(result.complete).toBe(false);
  });

  it('stops at the deadline, read from the clock it is given', () => {
    let clock = 0;
    // Charge each run, so checking the clock an extra time costs nothing.
    const now = () => clock;
    const measured: Sink = { ...quiet, run() { clock += 100; } };
    expect(walkRuns('a; b; c; d; e; f; g; h', measured, { ...LIMITS, now }).complete).toBe(false);
    expect(clock).toBe(LIMITS.deadline);
    clock = 0;
    expect(walkRuns('a', measured, { ...LIMITS, now }).complete).toBe(true);
    // Judging counts too: a slow guard ends the walk after the run it was judging.
    clock = 0;
    const slow: Sink = {
      ...quiet,
      run() {
        clock += 1_000;
      },
    };
    expect(walkRuns('a', slow, { ...LIMITS, now: () => clock }).complete).toBe(false);
  });

  it('counts the work a guard reports while judging one run', () => {
    let judged = 0;
    const costly: Sink = {
      ...quiet,
      run(_run, charge) {
        for (let i = 0; i < 100_000; i++) {
          judged++;
          charge(64);
        }
      },
    };
    expect(walkRuns('a', costly).complete).toBe(false);
    expect(judged).toBeLessThan(LIMITS.work / 64 + 1);
  });

  it('marks a walk cut off by depth as incomplete', () => {
    let script = 'a';
    for (let i = 0; i < 6; i++) script = `eval ${script.replace(/[^a-z]/g, '\\$&')}`;
    expect(walkRuns(script, quiet).complete).toBe(false);
  });

  it('charges the text it scans for an xargs or find path, found or not', () => {
    expect(walkRuns(`xargs xargs echo ${'x'.repeat(100_000)}`, quiet).work).toBeGreaterThan(300_000);
    for (const wrapper of ['xargs ', 'find -exec ', 'xargs -I _ ']) {
      const spent = walkRuns(`${wrapper.repeat(1_000)}echo ${'x'.repeat(100_000)}`, quiet);
      expect(spent.complete).toBe(false);
      expect(spent.runs).toBeLessThan(20);
    }
  });

  it('reads heredoc bodies in one pass', () => {
    const started = performance.now();
    const segments = readCommand(`${'cat <<E\nE\n'.repeat(20_000)}${'x\n'.repeat(40_000)}`);
    expect(segments?.filter((segment) => segment.heredocBodies.length === 1)).toHaveLength(20_000);
    expectUnderMs(performance.now() - started, 2000);
  });

  it('reads a word with heredocs in backticks in one pass', () => {
    const word = `"$(echo \`${'cat <<X\nX\n'.repeat(3_000)}\`"$x")"`;
    const started = performance.now();
    expect(runs(copies(4, `echo ${word}`)).at(-1)).toMatch(/^(?:limit|unreadable)$/);
    expectUnderMs(performance.now() - started, 2000);
  });
});

describe('walkRuns is bounded', () => {
  const nest = (levels: number): string => {
    let script = 'a';
    for (let i = 0; i < levels; i++) script = `eval ${script.replace(/[^a-z]/g, '\\$&')}`;
    return script;
  };
  it('follows five nested scripts and reports a sixth', () => {
    expect(runs(nest(5)).at(-1)).toBe('a');
    expect(runs(nest(6)).at(-1)).toBe('limit');
  });
  // Each stage doubles what it is given, so stage 20 passes the budget. The walk must stop there, however
  // many stages follow: the number of programs it reported is the work it did.
  it.each<[string, string]>([
    ['cat with two operands', 'cat - -'],
    ['cat of two substitutions', 'cat <(cat) <(cat)'],
    ['a list', '{ cat; cat; }'],
    ['a subshell', '(cat; cat)'],
    ['a branch', 'if cat; then cat; fi'],
    ['a case', 'case x in a) cat ;;& *) cat ;; esac'],
    ['find', `find . -exec cat \\; -exec cat \\;`],
    ['printf', `printf '%s%s' "$(cat)" "$(cat)"`],
    ['echo', 'echo "$(cat)" "$(cat)"'],
  ])('stops early when %s copies its input in every stage', (_name, stage) => {
    const reported = (stages: number): string[] => runs(`echo a | ${Array(stages).fill(stage).join(' | ')} | bash`);
    const short = reported(28);
    expect(short.at(-1)).toBe('limit');
    expect(reported(300)).toEqual(short);
    expect(short.length).toBeLessThan(90);
  });
  it('stops early when a thousand operands copy the input', () => {
    const stage = `cat${' -'.repeat(1000)}`;
    const reported = runs(`echo a | ${Array(6).fill(stage).join(' | ')} | bash`);
    expect(reported.map((event) => event.slice(0, 5))).toEqual(['echo ', 'cat -', 'cat -', 'limit']);
  });
  it('reads and scans refused text only as often as the budget allows', () => {
    // 100,000 characters, each copy read and scanned: four copies fit, whatever the number of stages.
    const refused = `[[ $b == *x* ]]\n${'eval a  b;'.repeat(9_998)}`;
    for (const stages of [3, 8, 16]) {
      const reported = runs(`cat <<'E' | ${Array(stages).fill('cat - -').join(' | ')} | bash\n${refused}\nE`);
      expect(reported.filter((event) => event === 'unreadable')).toHaveLength(4);
      expect(reported.at(-1)).toBe('limit');
    }
  });
  it.each(['xargs ', 'xargs -n 1 ', 'runuser -u me ', 'runuser -u me -- ', 'su me -- '])('stops when %j nests', (wrapper) => {
    expect(runs(`${wrapper.repeat(8)}a`).length).toBeGreaterThan(0);
    const reported = runs(`${wrapper.repeat(4_000)}a`);
    expect(reported.length).toBeLessThan(400);
  });
  it('counts a word that it reads again for its dollar signs', () => {
    // Read once as a script and once as a word: four copies of 100,000 characters fit.
    const reported = runs(`cat <<'E' | ${Array(8).fill('cat - -').join(' | ')} | bash\na "$x${'y'.repeat(100_000)}"\nE`);
    expect(reported.filter((event) => event.startsWith('a '))).toHaveLength(4);
    expect(reported.at(-1)).toBe('limit');
  });
  it('counts the text that a replaced path rebuilds', () => {
    const reported = runs(`${'xargs -I_ '.repeat(1_000)}a ${'x'.repeat(90_000)}_`);
    expect(reported.at(-1)).toBe('limit');
    expect(reported.length).toBeLessThan(15);
  });
  it('stops when find commands nest', () => {
    expect(runs(`${'find -exec '.repeat(4000)}a`).at(-1)).toMatch(/^(?:a|limit)$/);
  });
});

// Real Bash is the oracle. MARK is the only program the scripts add, and all it does is create a file.
describe('every command Bash runs is reported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shell-runs.'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
  let serial = 0;
  const here = (before: string, text: string, after = ''): string => {
    const end = `E${serial++}`;
    return `${before.replace('<<', `<<'${end}'`)}\n${text}\n${end}\n${after}`;
  };
  const runsIt: Record<string, (text: string) => string> = {
    'cat heredoc to a shell': (t) => here('cat << | bash', t),
    'brace group heredoc to a shell': (t) => here('{ cat <<; } | bash', t),
    'subshell heredoc to a shell': (t) => here('(cat <<) | bash', t),
    'cat in a group with a heredoc': (t) => here('(cat) << | bash', t),
    'shell heredoc': (t) => here('bash <<', t),
    'subshell with a heredoc': (t) => here('(bash) <<', t),
    'brace group with a heredoc': (t) => here('{ bash; } <<', t),
    'nested shell on stdin': (t) => here("bash -c 'bash' <<", t),
    'source stdin': (t) => here("bash -c 'source /dev/stdin' <<", t),
    'stdin path': (t) => here('bash //dev/stdin <<', t),
    'here-string': (t) => `(bash) <<< ${quote(t)}`,
    echo: (t) => `echo ${quote(t)} | bash`,
    printf: (t) => `printf '%s\\n' ${quote(t)} | bash`,
    'process substitution': (t) => `bash <(printf '%s\\n' ${quote(t)})`,
    'inline script': (t) => `bash -eo pipefail -c ${quote(t)}`,
    'script from a substitution': (t) => here('bash -c "$(cat <<', t, ')"'),
    eval: (t) => `eval ${quote(t)}`,
    substitution: (t) => `x=$(\n${t}\n)`,
    find: (t) => `find . -maxdepth 0 -exec bash -c ${quote(t)} \\;`,
    xargs: (t) => `echo x | xargs bash -c ${quote(t)}`,
    branch: (t) => `if false; then :; else\n${t}\nfi`,
    loop: (t) => `for i in 1; do\n${t}\ndone`,
    function: (t) => `f() {\n${t}\n}\nf`,
    exec: (t) => here('exec <<', t, 'bash'),
  };
  const inert: Record<string, (text: string) => string> = {
    argument: (t) => `: ${quote(t)}`,
    'heredoc to a file': (t) => here('cat > /dev/null <<', t),
    'syntax check': (t) => here('cat << | bash -n', t),
    comment: (t) => t.split('\n').map((line) => `# ${line}`).join('\n'),
  };

  function compare(scripts: Map<string, string>): { ran: string[]; missed: string[]; extra: string[]; unreadable: string[] } {
    const bin = mkdtempSync(join(dir, 'case.'));
    writeFileSync(join(bin, 'MARK'), '#!/bin/sh\n: > "$MARK_FILE"\n');
    chmodSync(join(bin, 'MARK'), 0o755);
    const names = [...scripts.keys()];
    names.forEach((name, i) => writeFileSync(join(bin, `${i}.sh`), `${scripts.get(name)}\n`));
    writeFileSync(join(bin, 'all'), `for i in $(seq 0 ${names.length - 1}); do MARK_FILE="$PWD/$i.ran" bash "$i.sh" </dev/null >/dev/null 2>&1 & [ $((i % 12)) -ne 0 ] || wait; done; wait\n`);
    spawnSync('bash', ['all'], { cwd: bin, env: { PATH: `${bin}:${process.env.PATH}` } });
    const result = { ran: [] as string[], missed: [] as string[], extra: [] as string[], unreadable: [] as string[] };
    names.forEach((name, i) => {
      const seen = runs(scripts.get(name) ?? '');
      const ran = existsSync(join(bin, `${i}.ran`));
      if (ran) result.ran.push(name);
      if (seen.includes('unreadable')) result.unreadable.push(name);
      else if (ran && !seen.includes('MARK')) result.missed.push(name);
      else if (!ran && seen.includes('MARK')) result.extra.push(name);
    });
    return result;
  }

  it('for each form, and for each pair of forms nested', () => {
    const scripts = new Map<string, string>();
    for (const [outer, wrap] of Object.entries(runsIt)) {
      scripts.set(outer, wrap('MARK'));
      for (const [inner, fill] of Object.entries(runsIt)) scripts.set(`${outer} / ${inner}`, wrap(fill('MARK')));
    }
    const { ran, missed, extra, unreadable } = compare(scripts);
    expect(missed).toEqual([]);
    expect(extra).toEqual([]);
    // The reader refuses a semicolon after a heredoc in a substitution, so the guard falls back to the raw text.
    expect(unreadable).toEqual(['substitution / brace group heredoc to a shell']);
    expect(ran.length).toBe(scripts.size);
  }, 60_000);

  it('and not a command that Bash only reads', () => {
    const scripts = new Map<string, string>();
    for (const [outer, wrap] of Object.entries(inert)) {
      for (const [inner, fill] of Object.entries(runsIt)) scripts.set(`${outer} / ${inner}`, wrap(fill('MARK')));
    }
    const { ran, extra, unreadable } = compare(scripts);
    expect(ran).toEqual([]);
    expect(extra).toEqual([]);
    expect(unreadable).toEqual([]);
  }, 60_000);
});

/** Where each run's stdout goes: `program -> into | files | captured`, one line per run. */
function outputs(command: string): string[] {
  const out: string[] = [];
  walkRuns(command, {
    run: ({ program, output, lookup }) =>
      out.push(`${lookup ? '?' : ''}${program} -> ${[...output.into()].join(',')} | ${output.files.join(',')}${output.captured ? ' | captured' : ''}`),
    unreadable: () => out.push('unreadable'),
    limit: () => out.push('limit'),
    enter: () => {},
    leave: () => {},
  });
  return out;
}

describe('walkRuns says where the output of a run goes (#5688)', () => {
  it.each<[string, string[]]>([
    ['a | b | c', ['a -> b,c | ', 'b -> c | ', 'c ->  | ']],
    ["bash -c 'a | b' | c", ['bash -> c | ', 'a -> b,c | ', 'b -> c | ', 'c ->  | ']],
    // The group's own redirect is reported as a run with no program; its file is in `writes`, not here.
    ['{ a; } > out', ['a ->  | out', ' ->  | ']],
    ["bash -c 'a > in' > out", ['bash ->  | out', 'a ->  | in,out']],
    ['x=$(a | b)', ['a -> b |  | captured', 'b ->  |  | captured', ' ->  | ']],
    ['c <(a) "`b`"', ['a ->  |  | captured', 'b ->  |  | captured', 'c ->  | ']],
    ['a > >(b)', ['b ->  | ', 'a ->  | >(b)']],
    ['(a) | { b; } | c', ['a -> {,c | ', 'b -> c | ', 'c ->  | ']],
    ['command -v a; command a', ['?a ->  | ', 'a ->  | ']],
  ])('%j', (command, expected) => {
    expect(outputs(command)).toEqual(expected);
  });

  it('charges each name a guard reads, so a long pipeline read to its end stops at the limit', () => {
    const limits = { ...LIMITS, work: 50_000 };
    let read = 0;
    let stopped = false;
    walkRuns(`a | ${Array(20_000).fill('b').join(' | ')}`, {
      run: ({ output }) => {
        for (const _ of output.into()) read++;
      },
      unreadable: () => {},
      limit: () => (stopped = true),
      enter: () => {},
      leave: () => {},
    }, limits);
    expect(stopped).toBe(true);
    expect(read).toBeLessThan(50_000);
  });
});
