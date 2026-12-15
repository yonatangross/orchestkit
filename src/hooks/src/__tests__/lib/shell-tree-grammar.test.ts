import { spawnSync } from 'node:child_process';
import { forEachChild, parse, type SyntaxNode } from 'unbash';
import { expect, it } from 'vitest';
import { type Pipeline, readTree } from '../../lib/shell-tree.js';

const quotedBraceWords = [
  `"\`echo "{'"',b}$(MARK)" #'\`"`,
  `"$$(x"'")"{"'",b}"'$(MARK)\\'`,
  `"$\${ x"'";}{"'",b}"'$(MARK)\\'`,
  `\`echo '\${ x'\`"';}"'\`{"'",b}"'$(MARK)\\'`,
  `"$(echo "{'"',b}$(MARK)" #'\n)"`,
];
it.each(quotedBraceWords)('refuses a quoted brace shape with an opener in %s', word => {
  expect(readTree(`echo ${word}`)).toEqual({ kind: 'unreadable' });
});

// Each production rotates MARK through every slot, including inert data. The
// seed varies the surrounding list, prefix, group, pipe and input redirect.
function generate(rounds: number) {
  let seed = 5688;
  function pick(...options: string[]) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return options[Math.floor(seed / 2 ** 32 * options.length)];
  }
  const cases = new Set<string>();
  const refused = new Set<string>();
  for (const word of quotedBraceWords) {
    for (const position of ['%', 'a %', 'a x=%', 'for v in %; do a; done', 'a >%', 'a="$(b %)"',
      'select v in %; do a; done', 'x=(%)']) {
      refused.add(position.split('%').join(word));
    }
  }
  for (const opener of ['$(', '<(', '>(']) {
    for (const prefix of ['!', 'time', 'time -p', 'coproc']) rotate(`a ${opener}2>f ${prefix} @)`, refused);
    rotate(`a ${opener}@ <<E\nx\nE\nb ; @\n)`, refused);
    rotate(`a ${opener}@ <<E ; @\nx\nE\n)`, refused);
  }
  for (const prefix of ['', 'echo ', 'x=', 'a >', 'a <<<']) {
    rotate(`${prefix}"$$("'")" $(@) #'`, refused);
    rotate(`${prefix}"$$(@)"`, refused);
    rotate(`${prefix}"$$("; @; : ")"`, refused);
  }
  for (let round = 0; round < rounds; round++) {
    const prefix = pick('', '! ', 'time -p ');
    const [open, close] = pick('( % )', '{ %; }', '%').split('%');
    const pipe = pick('', '@ | ', '@ |& ');
    const redirect = pick('', ' < @', ' <<< @', ' 2> @');
    for (const body of ['@ @', '@ "$(@ | @)"', "@ '$(@)'", '@ <(@)', '@ > "$(@)"',
      'if @; then @; fi', '@ && @', '@ # @\n@', '@ `@ | @`', '@ "`@`"', '@ >&-', '@ file[0-9]']) {
      const pattern = `${prefix}${pipe}${open}${body}${close}${redirect}`;
      rotate(pattern);
    }
    for (const delimiter of ['E', "'E'"]) rotate(`${pipe}${open}@${close} <<${delimiter}\n@ $(@)\nE\n@`);
    for (const body of ['>&-@', '<&-"@"', 'a[b[1]]=@ @', '{a[0]}>@ @', 'time<(@) @',
      "@ {$,x}['$(@)']", "@ {$,x}{a['$(@)']}", "@ {Z..a}'$(@)'",
      '@ {a,b}$(@)', '@ >{a,b}$(@)', 'for v in {a,b}$(@); do @; done',
      'select v in {a,b}$(@); do @; done', 'v=({a,b}$(@)) @',
      '!>(@) @', '@ `@ # note\\\n@`', '2147483648>out @', '@ "$(cat <<E\nx\nE)"; @; : "\nE\n)"',
      "echo $(( '$(@)' ))", '(( "$(@)" ))', '[[ a && # @\n b ]]', '[[ a =~ (x)]] || @ ]]',
      'echo $(( @ $(case x in x) @;; esac) ))', 'echo "$(( @ $(a `@ # )`) ))"',
      '[[ -n \\ ]] || @ ]]', '((@)\\\n)', 'cat <<E; [[ a ||\n b ]]; @\nE\n c ]]',
      'cat <<E && x=(a\n@\nE\nc)', `echo "\${x:-<(@)}"`, `echo "\${x:-'$(@)'}"`,
      "for ((i='$(@)';;)); do a; done", '[[ ( @ )]]', 'x=([i]=@)', 'function f#c { a; }\n{ @; }',
      'echo $"$(@)"', "echo $'\\e@'", `cat <<E\n\${x:-'$(@)'}\nE\n@`, `cat <<\${x:-a}\n@\n\${x:-a}\n@`]) {
      rotate(`${prefix}${open}${body}${close}${redirect}`, refused);
    }
  }
  function rotate(pattern: string, output = cases) {
    const slots = pattern.split('@').length - 1;
    for (let marker = 0; marker < slots; marker++) {
      let slot = 0;
      output.add(pattern.replace(/@/g, () => slot++ === marker ? 'MARK' : `w${slot}`));
    }
  }
  return { cases: [...cases], refused: [...refused] };
}

// The grammar uses simple producers and at most one input on each node.
function oracle(source: string) {
  const hits: string[] = [];
  function visit(n: SyntaxNode, input: string) {
    if (n.type === 'Script') expect(n.errors ?? []).toEqual([]);
    if (n.type === 'Pipeline') {
      n.commands.forEach((cmd, index) => {
        const producer = n.commands[index - 1];
        visit(cmd, producer?.type === 'Command' ? `pipe ${producer.name?.value}` : input);
      });
      return;
    }
    let feed = input;
    if (n.type === 'Command' || n.type === 'Redirected') {
      for (const r of n.redirects) {
        if (r.type === 'HereDoc') feed = `doc ${r.body.text}`;
        else if (r.operator.startsWith('<')) feed = `${r.operator} ${r.target?.value}`;
      }
      if (n.type === 'Command' && n.name?.value === 'MARK') hits.push(feed);
    }
    forEachChild(n, child => visit(child, n.type === 'Redirected' && child === n.command ? feed : input));
  }
  visit(parse(source), 'stdin');
  return hits;
}

function markerInputs(list: Pipeline[], input = 'stdin', hits: string[] = []) {
  for (const { commands } of list) {
    commands.forEach(({ words, group, redirects }, index) => {
      const inherited = index ? `pipe ${commands[index - 1].words[0].value}` : input;
      let feed = inherited;
      for (const { here, op, target } of redirects) {
        if (here) feed = `doc ${here.text}`;
        else if (op.startsWith('<')) feed = `${op} ${target.value}`;
        for (const sub of here?.subs ?? target.subs) markerInputs(sub.list, inherited, hits);
      }
      if (words[0]?.value === 'MARK') hits.push(feed);
      for (const word of words) for (const sub of word.subs) markerInputs(sub.list, inherited, hits);
      if (group) {
        markerInputs(group.condition ?? [], feed, hits);
        markerInputs(group.list, feed, hits);
      }
    });
  }
  return hits;
}

const { cases, refused } = generate(8);
for (const op of ['>', '<']) {
  it.each(['x', 'fd_2'])(`rejects a named descriptor as the target of ${op} in %s`, name => {
    const source = `a ${op} {${name}}>f`;
    expect(spawnSync('bash', ['-n'], { input: source, timeout: 5000 }).status).toBe(2);
    expect(readTree(source)).toEqual({ kind: 'unreadable' });
  });
}
it.each(refused)('refuses the entire generated list in %s', source => {
  expect(spawnSync('bash', ['-n'], { input: source, timeout: 5000 }).status).toBe(0);
  expect(readTree(source)).toEqual({ kind: 'unreadable' });
});

it.each(cases)('agrees on the marker and its input in %s', source => {
  expect(spawnSync('bash', ['-n'], { input: source, timeout: 5000 }).status).toBe(0);
  const tree = readTree(source);
  expect(tree.kind).toBe('ok');
  if (tree.kind === 'ok') expect(markerInputs(tree.list)).toEqual(oracle(source));
});
