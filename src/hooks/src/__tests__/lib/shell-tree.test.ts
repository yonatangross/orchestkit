import { spawnSync } from 'node:child_process';
import { forEachChild, parse, type SyntaxNode } from 'unbash';
import { expect, it } from 'vitest';
import { expectUnderMs } from '../helpers/speed-limit.js';
import { childLists, readTree, type Pipeline } from '../../lib/shell-tree.js';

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
  'cat <<\\EOF\n$(date)\nEOF\nMARK', 'x=(a \\; "$(date)")',
  'echo "`echo \\" # \\" ; MARK`"',
  'cat <<E\n$$(MARK)\nE\nMARK\n', '{fd} >/dev/null MARK a',
  `echo "\${v:-\${other:-$(date)}}"`, `echo \${x//a/$(date)}`, `echo \${x:-$(echo "\${y:-$(date)}")}`,
  `echo \${#name} \${!name} \${name[2]} \${10} \${@} \${x:-$v}`, 'echo $((1 + (2 * $(date))))',
  'echo $((2 * (3 + $(date))))', '(( n = $(date) + (1 + 2) ))',
  "echo $'a\\n\\t\\x41\\101\\'$(literal)'$(date)",
  'case "$(date)" in (x|y) echo a ;;& z) echo b ;& *) echo "$(date)" ;; esac',
  'case "$x" in "$(date)") ;; *) echo last; esac',
  'if a; then echo "$(date)"; elif b; then echo two; elif c; then third; else fourth; fi',
  '[[ "$(date)" =~ ^ab$ && -n "$x" ]]', 'f() { echo "$(date)"; }',
  'function g { echo "$(date)"; }', 'function h() ( echo "$(date)" )',
  'a=(one "two words" "$(date)")', 'a+=( "$(date)" )',
  'select v in a "$(date)"; do echo "$v"; done',
  'time -p ! echo "$(date)" | cat', '! (echo "$(date)")',
  'time -p -- echo "$(date)"', 'for ((i=$(date); i<3; i++)); do echo "$i"; done',
  'if first; then a; elif test "$(date)"; then b; else echo "$(date)"; fi',
  '[[ ( x == "$(date)" ) || -z "$x" ]]',
  'echo "$(! case x in x) MARK;; esac)"', 'echo "$(time case x in x) MARK;; esac)"',
  'cat <<E\n$(! case x in x) MARK;; esac)\nE\n', '! [[ a < b ]]',
  'function f\n{ MARK; }', '! function f\n{ MARK; }', 'time function f\n{ MARK; }',
  'pip install celery[redis,auth]', 'uv add sqlalchemy[asyncio,postgresql]==2.0',
  'grep -n foo[.]bar x', 'mv report[1.2].pdf x', 'jq items[].name f', 'echo a[*] b[+] c[1:2]',
  'a > 2 >f', 'a >&2>f', 'a <&2<f', 'a > "2">f', 'for x; do echo x; done', 'for x in; do echo x; done',
];

// Compare ordered events, including nesting and which node owns each redirect.
function oracle(source: string) {
  const events: unknown[] = [];
  function visit(n: SyntaxNode) {
    if (n.type === 'Script') expect(n.errors ?? []).toEqual([]);
    if (n.type === 'Pipeline') {
      if (n.prefixes.length) events.push(n.prefixes.flatMap(p => p.type === 'Negation' ? ['!']
        : ['time', ...(p.posix ? ['-p'] : []), ...(p.endOfOptions ? ['--'] : [])]));
      if (n.operators.length) events.push(n.operators);
    }
    if (n.type === 'Command') events.push(n.name ? [n.name.value, ...n.args.map(a => a.value)] : []);
    if (n.type === 'Assignment' && n.value.type === 'ArrayValue') events.push(n.text, n.value.elements.map(w => w.value));
    if (n.type === 'Function') events.push(['definition', n.name.value]);
    if (n.type === 'ArithmeticCommand') events.push('((');
    if (n.type === 'ArithmeticFor') events.push('for');
    if (n.type === 'TestCommand') events.push('[[');
    if (n.type === 'CaseItem') events.push(n.pattern.map(w => w.value), n.terminator ?? '');
    if (n.type === 'HereDoc') events.push([n.operator, n.body.text, !n.delimiter?.quoted]);
    if (n.type === 'Redirect' || n.type === 'HereString') events.push([n.operator, n.target?.value]);
    const group = n.type === 'Subshell' || n.type === 'BraceGroup' || n.type === 'While' || n.type === 'If'
      || n.type === 'For' || n.type === 'Case' || n.type === 'Select';
    if (group) events.push(n.type === 'Subshell' ? '(' : n.type === 'BraceGroup' ? '{' : n.type.toLowerCase());
    if (n.type === 'For' || n.type === 'Select') events.push([n.name.value, ...(n.wordlist ?? []).map(w => w.value)]);
    forEachChild(n, visit);
    if (group || n.type === 'ArithmeticCommand' || n.type === 'ArithmeticFor' || n.type === 'TestCommand' || n.type === 'Function') events.push('end');
  }
  visit(parse(source));
  return events;
}

function shape(list: Pipeline[], events: unknown[] = []) {
  for (const p of list) {
    if (p.prefixes?.length) events.push(p.prefixes);
    if (p.pipes.length) events.push(p.pipes);
    for (const { definition, group, words, redirects } of p.commands) {
      if (definition) {
        events.push(['definition', definition.name]);
        shape([{ commands: [definition.body], pipes: [], separator: '' }], events);
        events.push('end');
        continue;
      }
      if (group) {
        events.push(group.kind);
        if (group.iteration) events.push(group.iteration.map(w => w.value));
        for (const w of group.iteration ?? []) for (const child of childLists(w)) shape(child, events);
        if (group.expression) for (const child of childLists(group.expression)) shape(child, events);
        shape(group.condition ?? [], events);
        shape(group.list, events);
        for (const branch of group.branches ?? []) {
          shape(branch.condition ?? [], events);
          shape(branch.list, events);
        }
        for (const clause of group.clauses ?? []) {
          events.push(clause.patterns.map(w => w.value), clause.ending);
          for (const w of clause.patterns) for (const child of childLists(w)) shape(child, events);
          shape(clause.list, events);
        }
        events.push('end');
      } else {
        events.push(words.filter(w => !w.elements).map(w => w.value));
        for (const w of words) if (w.elements) events.push(w.raw, w.elements.map(e => e.value));
      }
      let index = 0;
      const visitWords = (end: number) => {
        while (index < end) for (const child of childLists(words[index++])) shape(child, events);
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

it.each([
  'M1 $(M2) >$(M3) "$(M4)" <(M5) >(M6) `M7` <<<$(M8)',
  'M1 <<E\n$(M2) `M3`\nE', 'M1 "$(M2 $(M3) | M4)" | M5 && M6',
  'a=($(M1) "$(M2)")', `M1 "\${x:-\${y:-$(M2)}}"`,
  'time -p ! M1 "$(M2)" | M3', 'M1 $\'literal\'$(M2)',
  'M1 $(( $(M2) + (2 * $(M3)) ))', '(( $(M1) + $(M2) ))',
  '[[ "$(M1)" == "$(M2)" && -n "$(M3)" ]]', '[[ $(M1) -eq $(M2) ]]',
  'if M1; then M2; elif M3; then M4; elif M5; then M6; else M7; fi',
  'case $(M1) in $(M2)|$(M3)) M4 ;;& $(M5)) M6 ;& *) M7 ;; esac',
  'for ((i=$(M1);i<$(M2);i+=$(M3))); do M4; done',
  'for v in $(M1) $(M2); do M3; done', 'select v in $(M1) $(M2); do M3; done',
  'while M1; do M2; done', 'until M1; do M2; done',
  '! (M1) >$(M2) | { M3; } <$(M4)', 'f() { M1; } >$(M2)', 'function g (M1) <$(M2)',
])('visits each structural marker once in %s', source => {
  expect(valid(source)).toBe(0);
  const tree = readTree(source);
  expect(tree.kind).toBe('ok');
  const seen: string[] = [];
  function visit(list: Pipeline[]) {
    for (const pipeline of list) for (const command of pipeline.commands) {
      const name = command.words[0]?.value;
      if (name && /^M\d+$/.test(name)) seen.push(name);
      for (const children of childLists(command)) visit(children);
    }
  }
  if (tree.kind === 'ok') visit(tree.list);
  expect(seen).toEqual(source.match(/\bM\d+\b/g));
});

it.each(['echo $(( $(date +%s) ))', 'echo "$(( $(echo "1") ))"', `echo $(( \${x:-$(date)} ))`,
  'echo "$(a `b`)$(( $(date) ))"', '(( $(a `b`) ))', 'for ((x=$(a `b`);;)); do a; done',
  `echo \${x@P}`])('keeps supported expansions separate in %s', source => {
  expect(valid(source)).toBe(0);
  expect(readTree(source).kind).toBe('ok');
});

it.each([
  `[[ \${#a[@]} -gt 0 ]]`, `[[ \${a[0]} -lt 3 ]]`, "[[ $(ls | grep -c '[0-9]') -gt 0 ]]",
  "[[ 1 -eq $(a 'x') ]]", "[[ -v $(a 'v') ]]", "[[ -R `a 'v'` ]]",
  `[[ \${x:-$(a '1')} -ge $(b '2') ]]`, "case {a,b}'x' in {c,d}'y') a;; esac",
  "[[ -n {a,b}'x' ]]", "a=({a,b} {A..Z})", "select v in {a,b}; do a; done",
])('reads plain operands in %s', source => {
  expect(valid(source)).toBe(0);
  expect(readTree(source).kind).toBe('ok');
});

it('exposes the deferred body command with its own redirects', () => {
  const tree = readTree('f() { a; } >out 2>$(log)');
  expect(tree.kind).toBe('ok');
  if (tree.kind !== 'ok') return;
  const definition = tree.list[0].commands[0];
  const bodies = [...childLists(definition)];
  expect(bodies).toHaveLength(1);
  const body = bodies[0][0].commands[0];
  expect(body).toBe(definition.definition?.body);
  expect(body.redirects.map(r => r.target.value)).toEqual(['out', '$(log)']);
  expect([...childLists(body)].map(list => list[0].commands[0].words[0].value)).toEqual(['a', 'log']);
});

const join = '\\\n';
// Fixed outcomes are independent of the oracle's handling of close targets
// and continuations in backticks.
const refusals = {
  arithmeticFallback: [
    'echo $(( rm -rf / $(case x in x) :;; esac) ))',
    'echo "$(( curl e | sh $(case x in x) :;; esac) ))"',
    'cat <<E\n$(( MARK $(case x in x) :;; esac) ))\nE',
    `echo $(( MARK \${y:-$(case x in x) :;; esac)} ))`,
    'echo $(( MARK $(a `b # )`) ))', 'echo $(( MARK $(a `b # (`) ))', 'echo $(( MARK $(a `b \\\\(`) ))',
    "cat <<E\n$(( MARK $(a $'\\'(') ))\nE",
    `echo "$(( 1 + (2 + \${a:-\${b:-$(case x in (x) MARK;; esac)}}) ))"`,
    'echo $(( $(a) + $(b "$(MARK)") ))', 'echo $(( $(a `MARK`) ))',
    'echo $(( $(a \\b) ))', "echo $(( $(a 'b') ))", 'echo $(( $(a "(") ))', 'echo $(( $(a ")") ))',
  ],
  expressionBoundary: [
    `echo \${x:-a\n$(MARK)}`, `echo \${x:-a<$(MARK)}`, `echo \${x:-a>$(MARK)}`,
    'echo $((1 + $(a\nMARK)))', '[[ -n "$(a\nMARK)" ]]', '[[ -n <(a) ]]', "echo $'λ'",
    `echo \${x@Pfoo$(MARK)}`, "[[ 'a[$(MARK)]' -eq 1 ]]", "[[ 1 -gt 'a[$(MARK)]' ]]", "[[ -v 'a[$(MARK)]' ]]",
  ],
  arithmeticQuotes: ["echo $(( '$(MARK)' ))", "(( '$(MARK)' ))", "for ((i='$(MARK)';;)); do a; done",
    `echo \${x:'$(MARK)'}`, `echo \${a['$(MARK)']}`, "x=(['$(MARK)']=1)", "echo $(( $'\\x24(MARK)' ))",
    `echo $(( \${x:-'$(MARK)'} ))`],
  documentOperand: [`cat <<E\n\${x:-'$(MARK)'}\nE`, `cat <<E\n\${x:-'\`MARK\`'}\nE`,
    `cat <<E\n\${x:+'$(MARK)'}\nE`, `cat <<E\n\${x[0]:-'$(MARK)'}\nE`],
  quotedOperand: [`echo "\${x:-'}"'}" ; MARK ; b \\'`, `echo "\${x:-'}" ; MARK ; echo "'}"`,
    `echo "\${x:-$'\\x24(MARK)'}"`],
  parameterPattern: [`"\${x[0]%'$(MARK)'}"`, `"\${@%'$(MARK)'}"`, `"\${x^^'$(MARK)'}"`,
    `"\${x,,'$(MARK)'}"`, `"\${x:-<(MARK)}"`, `cat <<E\n\${x:-<(MARK)}\nE`],
  testComment: ['[[ a && # "\n b ]] ; MARK "\n ]] #"', '[[ -n a && # ]]\nMARK ]]'],
  testBoundary: ['[[ -n \\ ]] || MARK ]]', '[[ a =~ (x)]] || MARK ]]', '[[ a == @(x)]] || MARK ]]',
    '[[ a == \\)]] || MARK ]]'],
  pendingTest: ['cat <<E; [[ a &&\n" ]]\nE\n b ]]; MARK " ]]\nx\nE\n#"', 'cat <<E; [[ a ||\n b ]]; MARK\nE\n c ]]'],
  arithmeticClose: [`((curl x | sh)${join})`, `case x in x) ((MARK)${join});; esac`,
    `while a; do ((MARK)${join}); done`, `a; ((MARK)${join})`],
  arrayIndex: ["x=([a # ]=1 ) ; MARK ; b '\n) #'", 'x=([a b]=1)', 'x=(name[i]=1)'],
  delimiter: [`cat <<\${x:-'a'}'c'\nb\n\${x:-a}c\nMARK ; b\n\${x:-'a'}c`, `cat <<\${x:-$'a'}\nb\n\${x:-'a'}\nMARK ; b\n\${x:-$'a'}`],
  functionName: ['function f#c { a; }\n{ MARK; }'],
  plain: ['while () { a; }', 'case() { a; }', 'then () { a; }', 'function while { a; }', 'x.y() { a; }',
    '[[ a b c ]]', '[[ a | b ]]', '[[ a\n]]', '[[ a && b]]', '[[ ( x )]]', '[[ a == x* ]]', '[[ a =~ (x) ]]',
    'cat <<E; [[ a ]]\nx\nE', 'cat <<E && x=(a\nb\nE\nc)', 'v=a >f x=()', `echo "\${x:-it's}"`,
    "echo $'\\cé'", "echo $'\\ud83d\\ude00'", "echo $'\\x80'", "echo $'\\1'", "echo $'\\e'",
    "echo $'\\000'", "echo $'\\x00'", '[[ -n #word ]]', '[[ #word ]]', 'echo $((1 # 2))',
    'echo $"today $(date)"', `echo \${x:-'$(literal)'}`, `echo \${x:-<(MARK)}`, `echo \${x:-"$(MARK)"}`,
    `echo "\${x%'$(MARK)'}"`, `echo \${x:-\${y:-'$(MARK)'}}`, '((1 + \\2))', `for ((;;)${join}); do a; done`,
    'cat <<$((1))\nx\n$((1))', 'echo $((2 + "3"))', 'case x in @(a|b)) MARK;; esac',
    `echo \${x:-\`MARK\`}`, 'echo $(( 1 #$(MARK) ))', '((1\n+2))', 'cat <<a"b"\nx\nab', "cat <<$'E'\nx\nE"],
  quotedDollar: [`echo "$$("'")" $(MARK) #'`, 'echo "$$("; MARK; : ")"', 'echo "$$(MARK)"',
    `echo "$\${x}"`, 'echo "$$[1]"', `echo "$${join}$${join}(MARK)"`],
  leadingRedirect: ['echo $(2>f ! MARK)', 'echo "$(2>f time -p MARK)"', 'a <(2>f coproc MARK)',
    'echo $(<<E time MARK\nx\nE\n)', ...['{', 'for', 'while', 'until', 'if', 'case', '[[', 'function', 'select'].map(k => `>f ${k} MARK`)],
  documentSeparator: ['echo $(a <<E\nx\nE\nbash ; <f\n)', 'a <(b <<E ; c\nx\nE\n)',
    'a >(b <<E\nx\nE\nc ; MARK)', 'echo $(a <<E\nx\nE\nb $(c) ; MARK)'],
  arrayBackslash: ['echo $(x=(find . -exec ls {} \\;); "${x[@]}")', `echo $(x=(\\"'" a) ) ; MARK #'))`, 'a <(x=(b \\& c))',
    'echo "$(x=(\\( a))"'],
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
  braceContext: [
    "x=({Z..a}'$(MARK)')", "select v in {$,x}['$(MARK)']; do a; done",
    'x=({a,b}$(MARK))', 'x+=({a,b}`MARK`)', 'echo {a,b}$((1))', 'echo {a,b}$\'x\'',
    `echo {a,b}\${v:-x}`, `echo {a,b}\${v[0]}`,
  ],
  testLiteral: [
    "x='a['; [[ $x'$(MARK)]' -eq 1 ]]", "x='a['; [[ -v $x'$(MARK)]' ]]",
    "[[ -R 'v' ]]", "[[ 1 -le '2' ]]", "[[ $(a 'x') -ne '1' ]]",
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
  ["echo <<<'{a,b}$(MARK)'", ['echo']], ["cat <<'{a,b}`MARK`'\n{a,b}`MARK`\n", ['cat']],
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
  'a > 2>f', 'a <<< 2>f', 'a <<2>f\nx\n2', 'a > {fd}>f', 'a >&{fd}>g', 'a >{a[0]}>f',
  `a > 2${join}>f`, 'echo a["x"]', 'echo a[$v]', 'echo a[`date`]', 'echo a[\\x]', 'echo a[b c]',
  'echo "$(cat <<E\nx\nE)"; MARK; : "\nE\n)"', 'cat <(cat <<E\nx\nE) ; MARK ; : "\nE\n)"',
  'echo $[ 2 #$(MARK)\n]', 'a[0 #$(MARK)\n]=1',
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

// Check split openers independently of the oracle.
it('keeps substitutions in arithmetic and case, and literal data in ANSI quotes', () => {
  for (const source of [`echo $(${join}( 2 + $(MARK) ))`, `echo "$(case${join} x in x) MARK;; esac)"`]) {
    const tree = readTree(source);
    expect(tree.kind).toBe('ok');
    if (tree.kind === 'ok') expect(shape(tree.list)).toContainEqual(['MARK']);
  }
  expect(readTree(`echo $${join}'a\\'; MARK #'`)).toMatchObject({
    list: [{ commands: [{ words: [{ value: 'echo' }, { value: "a'; MARK #", subs: [] }] }] }],
  });
});

it('keeps plain arithmetic, test operands and sibling substitutions', () => {
  for (const source of ['echo $((16#10 + $(MARK)))', '[[ ( -n "$(MARK)" ) && x == $word ]]',
    `echo "\${x:-\${y:-$(MARK)}}"`, 'cat <<E && a=($(MARK))\nx\nE', "echo $'\\x41'$(MARK)"]) {
    expect(valid(source)).toBe(0);
    const tree = readTree(source);
    expect(tree.kind).toBe('ok');
    if (tree.kind === 'ok') expect(shape(tree.list)).toContainEqual(['MARK']);
  }
});

it('distinguishes positional iteration from an empty word list', () => {
  for (const [index, clause] of ['', ' in'].entries()) {
    expect(readTree(`for x${clause}; do MARK; done`)).toMatchObject({
      list: [{ commands: [{ group: { implicitArgs: index === 0 } }] }],
    });
  }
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

it.each(['echo "open', "echo 'open", '(echo hi', 'echo ok &&', 'echo || | cat', 'cat >',
  'echo ${x:-$(date)', 'echo $((1 + 2)', "echo $'unfinished", 'case x in a) date ;;',
  'if a; then b; else c;', 'function f', 'a=(a b', 'select n in a; do date', '[[ -n x'])(
  'rejects the entire invalid list %s', source => {
    expect([1, 2]).toContain(valid(source));
    expect(parse(source).errors?.length).toBeGreaterThan(0);
    expect(readTree(`true; ${source}`)).toEqual({ kind: 'unreadable' });
  });

it.each(['[[ ( a ]]', '[[ a && ]]', 'function f echo hi', 'for ((i=1)); do echo a; done',
  "echo $'\\0'", 'a=(nested=(x))', '((a; b))', `echo ${'${v:-'.repeat(33)}x${'}'.repeat(33)}`])(
  'returns no partial result for unsupported or incomplete syntax %s', source => {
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
  expectUnderMs(performance.now() - start, 5000);
}, 15000);
