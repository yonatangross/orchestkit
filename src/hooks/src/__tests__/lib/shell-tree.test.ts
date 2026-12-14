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
