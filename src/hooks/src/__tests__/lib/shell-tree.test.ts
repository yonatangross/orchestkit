import { spawnSync } from 'node:child_process';
import { forEachChild, parse, type SyntaxNode } from 'unbash';
import { expect, it } from 'vitest';
import { readTree, type Pipeline } from '../../lib/shell-tree.js';

// Public syntax fixtures for #5688. Bash only checks syntax.
const docs = [
  'cat <<EOF | bash', '{ cat <<EOF; } | bash', '(cat <<EOF) | bash',
  "bash -c 'sh' <<EOF", "bash -c 'source /dev/stdin' <<'EOF'",
  'bash //dev/stdin <<EOF', 'bash /proc/self/fd/0 <<EOF',
  "{ sed s/X/Y/ <<'EOF'; } | bash", "(cat <<'EOF' | sed s/X/Y/) | bash",
  '(bash) <<EOF', '{ bash; } <<EOF', "(cat) <<'EOF' | bash", "cat <<'EOF' | bash -n",
].map(line => `${line}\necho X\nEOF\n`);
const corpus = [
  ...docs, "bash -eo pipefail -c 'echo $LABEL'", 'echo hello | bash',
  'bash <(echo hello)', 'find . -exec echo {} \\;', "su -c 'echo hello'",
  "(bash) <<< 'echo hello'", "git commit -m 'mention `echo hello`'",
  "cat > notes <<'E'\nhello\nE\nls | bash", "cat > notes <<'E'\nhello\nE\nbash < run.sh",
  '(while read line; do echo "$line"; done) < notes', 'xargs "$cmd"',
  '(for x in a b; do echo "$x"; done) | cat', 'if true; then echo ok; fi',
  'echo "$(printf hello | cat)" `date`', 'echo a && (echo b | cat) || echo c',
  'cat <<A <<B\nfirst\nA\nsecond\nB\n', 'cat <<E\n$(date)\nE\n',
  'cat <<A "$(cat <<B\ninner\nB\n)"\nouter\nA\n', "cat <<'E'\n$(date)\nE\n",
  'echo "`echo \\" # \\" ; MARK`"', 'cat <<E\n$$(MARK)\nE\nMARK\n', '{fd} >/dev/null MARK a',
];

// Compare ordered events, including nesting and which node owns each redirect.
function oracle(source: string) {
  const events: unknown[] = [];
  function visit(n: SyntaxNode) {
    if (n.type === 'Script') expect(n.errors ?? []).toEqual([]);
    if (n.type === 'Pipeline') events.push(n.operators);
    if (n.type === 'Command') events.push([n.name?.value, ...n.args.map(a => a.value)]);
    if (n.type === 'HereDoc') events.push([n.operator, n.body.text, !n.delimiter?.quoted]);
    if (n.type === 'Redirect' || n.type === 'HereString') events.push([n.operator, n.target?.value]);
    const group = n.type === 'Subshell' || n.type === 'BraceGroup' || n.type === 'While' || n.type === 'If' || n.type === 'For';
    if (group) events.push(n.type === 'Subshell' ? '(' : n.type === 'BraceGroup' ? '{' : n.type.toLowerCase());
    if (n.type === 'For') events.push([n.name.value, ...(n.wordlist ?? []).map(w => w.value)]);
    forEachChild(n, visit);
    if (group) events.push('end');
  }
  visit(parse(source));
  return events;
}

function shape(list: Pipeline[], events: unknown[] = []) {
  for (const p of list) {
    if (p.pipes.length) events.push(p.pipes);
    for (const { group, words, redirects } of p.commands) {
      if (group) {
        events.push(group.kind);
        if (group.iteration) events.push(group.iteration.map(w => w.value));
        shape(group.condition ?? [], events);
        shape(group.list, events);
        events.push('end');
      } else events.push(words.map(w => w.value));
      let index = 0;
      const visitWords = (end: number) => {
        while (index < end) for (const sub of words[index++].subs) shape(sub.list, events);
      };
      for (const { op, target, here, afterWords } of redirects) {
        visitWords(afterWords);
        events.push(here ? [op, here.text, here.expands] : [op, target.value]);
        for (const sub of here?.subs ?? target.subs) shape(sub.list, events);
      }
      visitWords(words.length);
    }
  }
  return events;
}

const valid = (input: string) => spawnSync('bash', ['-n'], { input, timeout: 5000 }).status;
const join = '\\\n';
// Fixed outcomes are independent of the oracle's handling of close targets
// and continuations in backticks.
const refusals = {
  quotedDollar: [`echo "$$("'")" $(MARK) #'`, 'echo "$$("; MARK; : ")"', 'echo "$$(MARK)"',
    `echo "$\${x}"`, 'echo "$$[1]"', `echo "$${join}$${join}(MARK)"`],
  leadingRedirect: ['echo $(2>f ! MARK)', 'echo "$(2>f time -p MARK)"', 'a <(2>f coproc MARK)',
    'echo $(<<E time MARK\nx\nE\n)', ...['{', 'for', 'while', 'until', 'if', 'case', '[[', 'function', 'select'].map(k => `>f ${k} MARK`)],
  documentSeparator: ['echo $(a <<E\nx\nE\nbash ; <f\n)', 'a <(b <<E ; c\nx\nE\n)',
    'a >(b <<E\nx\nE\nc ; MARK)', 'echo $(a <<E\nx\nE\nb $(c) ; MARK)'],
  adjacent: ['a > {x}>f', 'a ;&>f', 'a <((b))', 'a >((b))'],
  redirect: ['a > 2>f'],
  brace: [
    "echo '{a,b}$(MARK)'", "echo '<(MARK){a,b}'", "echo '{a,b}>(MARK)'",
    "echo '`MARK`{1..3}'", `echo '{a,b}\${x:-v}'`, 'echo "\\{a,b}\\$(MARK)"',
    `echo "{a.${join}.b}$${join}(MARK)"`,
    "echo {$,x}['$(MARK)']", "echo {$,x}{a['$(MARK)']}", "echo {Z..a}'$(MARK)'",
    "echo {a,b$}['$(MARK)']", "echo {A..z..27}'$(MARK)'", "echo {{$,x},y}['$(MARK)']",
    "echo {$\\\n,x}['$(MARK)']", "echo {Z.\\\n.a}'$(MARK)'",
    "{Z..a}'$(MARK)'", "for v in {$,x}['$(MARK)']; do a; done", "a >{Z..a}'$(MARK)'",
    'echo x={a,b}$(MARK)', 'a=1 >out echo b={a,b}$(MARK)', 'echo >$(MARK){x,y}',
    'echo {x,y}`MARK`', 'echo {x,y}<(MARK)', 'echo {x,y}"a"', "echo 'a'{x,y}",
    'echo x}\\a', 'echo {a,b}#x', 'echo {a,b}[', 'echo ]{a,b}', 'echo {$,x}', 'echo {x,$}',
    'echo {a..Z}', 'echo {A..z..3}', 'echo {{Z..a},b}', 'echo {a..1}', 'echo {1..a}',
    'echo {a.\\\n.Z}', 'echo {x,y}$1', 'echo {$?,x}', 'echo {x,y}$$',
  ],
  close: ['>&-MARK a', '2>&-MARK a', '<&-MARK a', '>& -MARK a', '{fd}>&-MARK a',
    '<&-"MARK" a', 'echo x | <&-MARK', 'echo >&-#$(MARK)\nb', 'a >&-2>f',
    `>&${join}-MARK a`, `>&-${join}MARK a`, '>&-$(MARK)', '<&-\\MARK'],
  subscript: ['a[b[1] #$(MARK)\n]=1', 'a["]" #$(MARK)\n]=1', 'a[\\] #$(MARK)\n]=1',
    'a[$(echo ]) #$(MARK)\n]=1', 'a[`echo ]` #$(MARK)\n]=1',
    'x=1 a[b[1] #$(MARK)\n]=1', 'time a[b[1] #$(MARK)\n]=1',
    "a[']' ; MARK\n]=1", 'a[b[1] ; MARK ]=1', 'a[1] MARK', 'a[$i]=1 MARK',
    'x[0]=y >out a[b[1]]=1 MARK', 'x=y >out file[0-9]', 'echo a[b[1]]=1'],
  descriptor: ['{a[0]}>/dev/null MARK a', '{a[i]}<f MARK', '{a[@]}>f MARK', '{a[0]}<<E MARK\nx\nE'],
  backticks: ["`cat <<'E'\nE\\\n\nMARK\nE`", "`'MA\\\nRK' a`", '`echo # x\\\nMARK`', '"`echo # x\\\nMARK`"'],
  keyword: ['time<(x) MARK a', '!<(x) MARK a', 'time>(x) MARK', 'time -p<(x) MARK a',
    'time -p --<(x) MARK', 'if a; then<(b) c; fi', 'while a; do<(b) c; done', '{<(x) MARK; }',
    `time${join}<${join}(x) MARK`],
};
for (const [kind, rows] of Object.entries(refusals)) {
  it.each(rows)(`refuses ambiguous ${kind} in %s`, source => {
    expect(readTree(source)).toEqual({ kind: 'unreadable' });
  });
}

it.each(['MARK >&-', '>&- MARK', 'MARK >&-\n', 'MARK >&-; echo ok', 'MARK >&->out', `MARK >&${join}-`])(
  'reads a complete close target in %s', source => {
    const tree = readTree(source);
    expect(tree.kind).toBe('ok');
    if (tree.kind === 'ok') {
      const command = tree.list[0].commands[0];
      expect(command.words.map(w => w.value)).toEqual(['MARK']);
      expect(command.redirects[0]).toMatchObject({ op: '>&', target: { value: '-' } });
    }
  });

it.each([
  ['echo {a,b} {1..3} {a..z} {A..Z} file{,.bak} {$x,$y}', ['echo', '{a,b}', '{1..3}', '{a..z}', '{A..Z}', 'file{,.bak}', '{$x,$y}']],
  ['echo {-3..+2} {Z..A..2} {a,{b,c}}', ['echo', '{-3..+2}', '{Z..A..2}', '{a,{b,c}}']],
  [`echo {\${x},$y}`, ['echo', `{\${x},$y}`]],
  ['echo {a.\\\n.b} { } "$,"', ['echo', '{a..b}', '{', '}', '$,']],
  ['echo \\{x,y\\}"a" "{Z..a}"', ['echo', '{x,y}a', '{Z..a}']],
  ["x={a,b}'lit' echo", ['x={a,b}lit', 'echo']], ["echo <<<{a,b}'lit'", ['echo']],
  ["cat <<E\n{Z..a}'lit'\nE", ['cat']],
  ["echo '$(MARK)' '{a,b}'", ['echo', '$(MARK)', '{a,b}']],
  ["echo '$(MARK),{a}' '{a}..$(MARK)'", ['echo', '$(MARK),{a}', '{a}..$(MARK)']],
  [`echo '{a,b}\${name}'`, ['echo', `{a,b}\${name}`]],
  ["x='{a,b}$(MARK)' echo", ['x={a,b}$(MARK)', 'echo']],
  ["echo <<<'{a,b}$(MARK)'", ['echo']], ["cat <<'{a,b}$(MARK)'\n{a,b}$(MARK)\n", ['cat']],
  ["cat <<E\n{a,b}$(MARK)\nE", ['cat']],
  ['echo "$$" "$$x"', ['echo', '$$', '$$x']], ['>out echo time', ['echo', 'time']],
  [">out '!' MARK", ['!', 'MARK']], ["echo \"$(cat <<'EOF'\nx\nEOF\n)\"", ['echo', "$(cat <<'EOF'\nx\nEOF\n)"]],
  ['a $(b <<E\nx\nE\n); c', ['a', '$(b <<E\nx\nE\n)']], ['a $(b $(c <<E\nx\nE\n); d)', ['a', '$(b $(c <<E\nx\nE\n); d)']],
  ['a[0]=1 MARK', ['a[0]=1', 'MARK']], ['x=1 a[index]+=value MARK', ['x=1', 'a[index]+=value', 'MARK']],
  ['echo file[0-9]', ['echo', 'file[0-9]']], ['x=1 >out echo file[ab].txt', ['x=1', 'echo', 'file[ab].txt']],
  ['echo "{a[0]}" >f', ['echo', '{a[0]}']], ['time <(x) MARK', ['<(x)', 'MARK']],
  ['echo `MARK`', ['echo', '`MARK`']], ['echo "`MARK`"', ['echo', '`MARK`']],
])('keeps supported words in %s', (source, expected) => {
    expect(valid(source)).toBe(0);
    const tree = readTree(source);
    expect(tree.kind).toBe('ok');
    if (tree.kind === 'ok') expect(tree.list[0].commands[0].words.map(w => w.value)).toEqual(expected);
});

it.each([
  'echo "$(! case x in x) MARK;; esac)"', 'echo "$(time case x in x) MARK;; esac)"',
  'cat <<E\n$(! case x in x) MARK;; esac)\nE\n', '! [[ a < b ]]',
  'echo "$(cat <<E\nx\nE)"; MARK; : "\nE\n)"', 'cat <(cat <<E\nx\nE) ; MARK ; : "\nE\n)"',
  'echo $[ 2 #$(MARK)\n]', 'a[0 #$(MARK)\n]=1', 'function f\n{ MARK; }',
  '! function f\n{ MARK; }', 'time function f\n{ MARK; }', `echo "$(case${join} x in x) MARK;; esac)"`,
  'in a', ']] &', '! | b', '99999999999999999999>f MARK',
])('rejects ambiguous or unsupported syntax as a whole: %s', source => {
  expect(readTree(source)).toEqual({ kind: 'unreadable' });
});

it.each([
  [`echo "$${join}(MARK)"`, 'echo "$(MARK)"'],
  [`cat <<E\n$${join}(MARK)\nE`, 'cat <<E\n$(MARK)\nE'],
  [`cat <<EOF\nEO${join}F\nMARK a\nEOF`, 'cat <<EOF\nEOF\nMARK a\nEOF'],
  [`cat <<E${join} | sh\n$(MARK)\nE`, 'cat <<E | sh\n$(MARK)\nE'],
  [`{${join} MARK; }${join} <<E\nbody\nE`, '{ MARK; } <<E\nbody\nE'],
  [`cat <${join}<E |${join}& MARK\nx\nE`, 'cat <<E |& MARK\nx\nE'],
  [`cat <<E\nx${join}E\n$(MARK)\nE`, 'cat <<E\nxE\n$(MARK)\nE'],
  [`echo a # tail${join}MARK`, 'echo a # tail\nMARK'],
  [`fo${join}r it${join}em i${join}n a; d${join}o MARK; don${join}e`, 'for item in a; do MARK; done'],
  [`MARK &${join}& echo ok`, 'MARK && echo ok'],
])('forms tokens after joining physical lines: %s', (source, logical) => {
  expect(valid(source)).toBe(0);
  const tree = readTree(source);
  expect(tree.kind).toBe('ok');
  if (tree.kind === 'ok') expect(shape(tree.list)).toEqual(oracle(logical));
});

// These three joins need fixed expectations independent of the oracle.
it.each([`echo $(${join}( 2 #$(MARK)\n))`, `echo $${join}'a\\'; MARK #'`])(
  'recognizes a split opener for an unsupported word: %s', source => {
    expect(valid(source)).toBe(0);
    expect(readTree(source)).toEqual({ kind: 'unreadable' });
  });

it.each([['2', `2${join}`], ['{fd}', '{fd}']])('attaches descriptor %s to the redirect', (fd, token) => {
  expect(readTree(`${token}>/dev/null MARK a`)).toMatchObject({
    kind: 'ok', list: [{ commands: [{ words: [{ value: 'MARK' }, { value: 'a' }],
      redirects: [{ fd, op: '>', target: { value: '/dev/null' } }] }] }],
  });
});

it('keeps literal newlines and escaped backslashes', () => {
  const text = `a${join}b`;
  expect(readTree(`echo '${text}' <<'E'\n${text}\nE`)).toMatchObject({
    list: [{ commands: [{ words: [{ value: 'echo' }, { value: text }],
      redirects: [{ here: { text: `${text}\n`, expands: false } }] }] }],
  });
  expect(readTree('echo a\\\\\nMARK')).toMatchObject({ list: [{}, { commands: [{ words: [{ value: 'MARK' }] }] }] });
});

it.each([['! MARK a | cat', ['!']], ['time -p MARK a', ['time', '-p']], [`ti${join}me -${join}p MARK a`, ['time', '-p']]])(
  'keeps pipeline prefixes separate: %s', (source, prefixes) => {
    const tree = readTree(source);
    expect(tree.kind).toBe('ok');
    if (tree.kind === 'ok') {
      expect(tree.list[0].prefixes).toEqual(prefixes);
      expect(tree.list[0].commands[0].words.map(w => w.value)).toEqual(['MARK', 'a']);
    }
  });

it.each(corpus)('agrees with Bash and the oracle on %s', source => {
  expect(valid(source)).toBe(0);
  const tree = readTree(source);
  expect(tree.kind).toBe('ok');
  if (tree.kind === 'ok') expect(shape(tree.list)).toEqual(oracle(source));
});

it.each(['echo "open', "echo 'open", '(echo hi', 'echo ok &&', 'echo || | cat', 'cat >'])(
  'rejects the entire invalid list %s', source => {
    expect(valid(source)).toBe(2);
    expect(readTree(`true; ${source}`)).toEqual({ kind: 'unreadable' });
  });

it('keeps substitution boundaries, descriptors and list operators', () => {
  expect(readTree('echo "$(date)" && (cat) 3<<-E\n\ttext\n\tE\n')).toMatchObject({
    kind: 'ok', list: [
      { separator: '&&', commands: [{ words: [{ value: 'echo' }, { subs: [{ kind: '$(', text: 'date' }] }] }] },
      { commands: [{ redirects: [{ fd: '3', here: { text: 'text\n' } }] }] },
    ],
  });
});

it('bounds size, node count and shared nesting without returning a prefix', () => {
  const nested = (n: number) => `${'( '.repeat(n)}true${')'.repeat(n)}`;
  expect(readTree(nested(32)).kind).toBe('ok');
  expect(readTree('x'.repeat(131072)).kind).toBe('ok');
  const start = performance.now();
  for (const input of ['x'.repeat(131073), 'a;'.repeat(12000), nested(33), nested(50000),
    `'${'x'.repeat(120000)}`, 'a\0b', 'cat <<E\nmissing', `echo \`${nested(32)}\``]) {
    const result = readTree(input);
    expect(result.kind).toBe('unreadable');
    expect('list' in result).toBe(false);
  }
  expect(performance.now() - start).toBeLessThan(5000);
}, 15000);
