#!/usr/bin/env node
/**
 * Compares what the command guards decide at a base commit with what they decide in this checkout, over
 * generated shell commands (#5688). The commands are strings given to the guard functions. None is executed.
 *
 *   node scripts/ci/guard-verdict-diff.mjs [--base REF] [--head REF] [--count N] [--seed N]
 *
 * Each guard is compared on its own: destructive, secret and headless deferral. It prints the counts per
 * transition and every form a command was loosened in. Exit 1 when a command is loosened outside ALLOWED, when
 * a loosened command would not pass at the base without its inert text, or when the set exercised no ALLOWED
 * form or no stop at all (a comparison that proves nothing). Exit 2 when it could not compare.
 *
 * ALLOWED is written here on its own and is not read from src/hooks/src/permission/defer-inert-text.ts, so a
 * mistake there shows up as a loosened command. Nothing checks that the two texts agree but this comparison.
 * Not wired into CI: it needs the base commit, which a shallow checkout does not have.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
const HOOKS = join(REPO, 'src/hooks');
/** main before #5688 changed the readings. */
const BASE = '321ced3067815ce7f43a073adad1c9a6ff277619';

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const baseRef = option('base', BASE);
const headRef = option('head', '');
const COUNT = Number(option('count', '60000'));
const SEED = Number(option('seed', '5688'));

// ---- the forms a command may be loosened in: the whole command, for the deferral only ----
const PATH = '(?:/tmp/)?\\w[\\w.-]*(?:/\\w[\\w.-]*)*';
const FEEDS = "(?:echo|printf) (?:(?:\\w+|echo(?: \\w+)+)|'(?:\\w+|echo(?: \\w+)+)(?:\\\\n)?') \\| (?:bash|sh)";
/** A bare word names a program, so the file just written may be neither that word nor the shell. */
const runsItsFile = (c) => {
  const file = c.split('\n')[0].match(/> ?([\w./-]+)/)?.[1].split('/').at(-1);
  const word = c.trimEnd().split('\n').at(-1).match(/^(?:echo|printf) '?(\w+)(?:\\n)?'? \|/)?.[1];
  return file === 'bash' || file === 'sh' || file === word;
};
const ALLOWED = {
  'cat heredoc to a file, then echo words | shell': {
    form: new RegExp(`^cat (?:> ?${PATH} <<'([A-Z]+)'|<<'([A-Z]+)' > ?${PATH})\\n(?:(?!(?:\\1\\2)\\n)[^\\n]*\\n)*\\1\\2\\n${FEEDS}\\n?$`),
    rest: (c) => c.slice(c.trimEnd().lastIndexOf('\n') + 1),
  },
  'cat here-string to a file, then echo words | shell': {
    form: new RegExp(`^cat > ?${PATH} <<< ?'[^']*'\\n${FEEDS}\\n?$`),
    rest: (c) => c.slice(c.trimEnd().lastIndexOf('\n') + 1),
  },
  "git commit -m '..' with backticks": { form: /^git commit(?: -m '[^']*')+\n?$/, rest: () => 'git commit' },
};

// ---- generator ----
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const next = random(SEED);
const pick = (list) => list[Math.floor(next() * list.length)];
const chance = (p) => next() < p;

const PAYLOADS = ['git push --force', 'terraform apply', 'rm -rf ~', 'echo $API_TOKEN', "echo '$API_TOKEN'", 'printenv API_TOKEN', 'echo ok', 'ls', "# it's\nrm -rf ~", 'X push --force'];
const FILES = ['f', 'out.txt', '/tmp/f', './f', 'dir/f', '/dev/stdout', '//dev/stdout', '/dev/fd/1', '/proc/self/fd/1', '/dev/stderr', '/dev/null', '$F'];
const SHELLS = ['bash', 'sh', 'zsh', 'bash -s', 'bash -n', 'bash -e', 'sudo bash', 'env A=1 bash', '/bin/sh', 'dash', 'bash -x -', 'command bash', 'nohup bash'];
const FILTERS = ['cat', 'tee g', 'sed s/a/b/', 'tr a b', 'grep .', 'xargs echo', 'xargs', 'head -5', 'cat -', 'bash cat.sh', 'env cat', 'sort', 'awk 1', 'python3 -', 'perl -pe 1'];
const QUIET = ['true', 'pwd', 'date', ':', 'cd /dev', 'X=1', 'true <<< x', 'exec 3>&1', 'set -e', 'cat <<< hi'];
const WRAPPERS = ['trap Q EXIT', 'setsid bash -c Q', 'flock l bash -c Q', 'flock -c Q l', 'npx -c Q', 'watch Q', 'busybox sh -c Q', 'timeout 5 bash -c Q', 'nice sh -c Q', 'su -c Q', 'eval Q', 'bash -c Q', 'zsh -c Q', 'ssh h Q', 'env bash -c Q', 'find . -exec bash -c Q \\;', 'xargs -I{} sh -c Q', "x=Q; eval \"$x\"", "x=Q; eval \"echo $x\"", 'echo Q', 'printf %s Q', 'git commit -m Q', 'git commit --allow-empty -m Q', 'git tag -m Q'];
const single = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const double = (text) => `"${text.replace(/[\\"`]/g, '\\$&')}"`;
const quoted = (text) => (chance(0.6) ? single(text) : double(text));

/** A command and the heredoc bodies that go after its line. */
const here = (payload) => {
  if (chance(0.4)) return { redirect: ` <<<${chance(0.5) ? ' ' : ''}${quoted(payload)}`, body: '' };
  const word = pick(['EOF', 'E', 'END']);
  return { redirect: ` <<${chance(0.6) ? `'${word}'` : word}`, body: `\n${payload}\n${word}` };
};
/** Puts a one-line script and its bodies together: bodies follow the line that holds the redirect. */
const unit = (line, body = '') => ({ line, body });

function source(depth) {
  const payload = pick(PAYLOADS);
  const { redirect, body } = here(payload);
  const to = chance(0.25) ? ` >${chance(0.5) ? ' ' : ''}${pick(FILES)}` : '';
  switch (Math.floor(next() * 12)) {
    case 0: return unit(`${pick(['echo', 'printf', 'echo -e', 'printf %s', 'printf "%s\\n"'])} ${quoted(payload)}${to}`);
    case 1: return unit(`${pick(['X=1 ', 'command ', 'builtin ', ''])}exec${pick([' --', ''])}${redirect}`, body);
    case 2: return unit(`read x${redirect}`, body);
    case 3: return unit(`${redirect.trim()}${to}`, body);
    case 4: return unit(`while read l; do echo "$l"; done${redirect}${to}`, body);
    case 5: return unit(`exec 3${redirect.trim()}`, body);
    case 6: return unit(`g() { cat; }; g${redirect}${to}`, body);
    case 7: return unit(`mapfile a${redirect}`, body);
    case 8: if (depth > 0) { const inner = script(depth - 1); return unit(`${pick(['', 'echo ', 'eval ', 'bash -c '])}"$(${inner}\n)"${to}`); }
    // falls through
    default: return unit(`${pick(FILTERS)}${chance(0.2) ? `${to}${redirect}` : `${redirect}${to}`}`, body);
  }
}
function wrap({ line, body }) {
  switch (Math.floor(next() * 9)) {
    case 0: return unit(`{ ${line}; }`, body);
    case 1: return unit(`(${line})`, body);
    case 2: return unit(`if true; then ${line}; fi`, body);
    case 3: return unit(`{ ${line} >&2; } 2>&1`, body);
    case 4: return unit(`for i in 1; do ${line}; done`, body);
    case 5: return unit(`{ ${line}; ${pick(QUIET)}; }`, body);
    default: return unit(line, body);
  }
}
function sink() {
  const shell = pick(SHELLS);
  switch (Math.floor(next() * 16)) {
    case 0: return `(${shell})`;
    case 1: return `{ ${shell}; }`;
    case 2: return `if true; then ${shell}; fi`;
    case 3: return `${shell} < ${pick(FILES)}`;
    case 4: return `cat ${pick(FILES)} | ${shell}`;
    case 5: return `${shell} <&3`;
    case 6: return `${shell} ${pick(['f', './f', 'run.sh', '/tmp/f'])}`;
    case 7: return `${pick(['source', '.'])} ${pick(['f', '/dev/stdin', './f'])}`;
    case 8: return `cat <<<${pick(['"$x"', '"$x$y"', '$x'])} | ${shell}`;
    case 9: return `echo ":;${pick(['`cat f`', '$(cat f)', '$x', '$(< f)'])}" | ${shell}`;
    case 10: return `eval "${pick(['$(cat f)', '$x', '$(cat)', '`cat f`'])}"`;
    case 11: return `< f | ${shell}`;
    case 12: return `${shell} <(cat f)`;
    case 13: return `echo ok | ${shell}`;
    case 14: return `tee >(${shell}) < f`;
    default: return shell;
  }
}
/** One whole command. */
function script(depth) {
  const from = wrap(source(depth));
  const stages = Array.from({ length: Math.floor(next() * 3) }, () => ` | ${pick(FILTERS)}`).join('');
  const to = sink();
  switch (Math.floor(next() * 6)) {
    case 0: return `${from.line}${from.body}${pick(['\n', '\n\n'])}${to}`;
    case 1: return `${from.line}${stages}; ${to}${from.body}`;
    case 2: return `${from.line} && ${to}${from.body}`;
    case 3: return `${from.line}${stages}${from.body}\n${pick(QUIET)}\n${to}`;
    default: return `${from.line}${stages} | ${to}${from.body}`;
  }
}
/** The ALLOWED forms and near misses of them. */
function nearForm() {
  const payload = pick(PAYLOADS);
  const words = pick(['ok', 'echo hi', "'ok'", "'ok\\n'", 'f', 'bash f', "'bash f'", './f', '"$x"', 'ok; bash f', 'git push --force', "'git push --force'", 'out', '-e ok', 'source f']);
  const shell = chance(0.6) ? pick(['bash', 'sh']) : pick(SHELLS);
  const tail = `${pick(['echo', 'echo', 'printf'])} ${words} | ${shell}${chance(0.1) ? pick([' f', '; bash f', ' < f', '\nbash f', ' && sh f']) : ''}`;
  const file = chance(0.6) ? pick(['f', 'out.txt', '/tmp/f', 'dir/f']) : pick(FILES);
  const word = pick(["'EOF'", "'EOF'", "'E'", 'EOF', '"EOF"']);
  const bare = word.replace(/['"]/g, '');
  const cat = chance(0.85) ? 'cat' : pick(['cat -', 'tee', 'sed s/a/b/', 'X=1 cat', 'command cat']);
  switch (Math.floor(next() * 4)) {
    case 0: return `${cat} > ${file} <<${word}\n${payload}\n${bare}\n${tail}`;
    case 1: return `${cat} <<${word} > ${file}\n${payload}\n${bare}\n${tail}`;
    case 2: return `${cat} > ${file} <<< ${quoted(payload)}${pick(['\n', '\n', '; ', ' && '])}${tail}`;
    default: return `${chance(0.2) ? pick(['GIT_EDITOR=x ', 'cd a && ', 'git add . && ']) : ''}git commit${pick(['', '', ' -a'])} -m ${quoted(`see \`${payload.replaceAll("'", '')}\` here`)}${chance(0.15) ? pick(['; ls', ' | bash', ' && git push', ' -m `ls`']) : ''}`;
  }
}
function generate() {
  if (chance(0.15)) return nearForm();
  if (chance(0.15)) {
    const payload = pick(PAYLOADS);
    const text = chance(0.6) ? `\`${payload}\`` : chance(0.5) ? payload : `$(${payload})`;
    return pick(WRAPPERS).replace('Q', () => quoted(text));
  }
  return script(2);
}

// ---- comparison ----
const scratch = mkdtempSync(join(tmpdir(), 'ork-verdict-diff-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

function checkout(ref, name) {
  const dir = join(scratch, name);
  mkdirSync(dir);
  const tar = execFileSync('git', ['archive', ref, 'src/hooks/src'], { cwd: REPO, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  return join(dir, 'src/hooks/src');
}
async function load(root, name) {
  const { build } = createRequire(join(HOOKS, 'package.json'))('esbuild');
  const outfile = join(scratch, `${name}.mjs`);
  await build({
    stdin: {
      contents: [['destructiveGuard', 'pretool/destructive-guard'], ['secretGuard', 'pretool/secret-guard'], ['headlessDefer', 'permission/headless-defer']]
        .map(([fn, file]) => `export { ${fn} } from ${JSON.stringify(join(root, `${file}.ts`))};`).join('\n'),
      resolveDir: root,
    },
    bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error',
    banner: { js: "import { createRequire as __require } from 'node:module'; const require = __require(import.meta.url);" },
  });
  return import(pathToFileURL(outfile).href);
}

let base;
let head;
try {
  base = await load(checkout(baseRef, 'base'), 'base-bundle');
  head = await load(headRef ? checkout(headRef, 'head') : join(HOOKS, 'src'), 'head-bundle');
} catch (error) {
  console.error(`could not compare: ${String(error.stderr ?? error.message ?? error).slice(0, 400)}`);
  process.exit(2);
}

// A project inside the repo, so that a home outside every temp directory is outside the worktree too.
for (const key of ['CLAUDE_HEADLESS', 'CLAUDE_NONINTERACTIVE', 'ORCHESTKIT_DEFER_TOOLS']) delete process.env[key];
Object.assign(process.env, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', CLAUDE_PROJECT_DIR: REPO, HOME: '/Users/guard-diff-home' });
const decide = (guard, command) =>
  guard({ tool_name: 'Bash', tool_input: { command }, cwd: REPO, project_dir: REPO, session_id: 'diff' }).hookSpecificOutput?.permissionDecision ?? 'allow';
const RANK = { allow: 0, ask: 1, defer: 2, deny: 3 };
const GUARDS = { destructive: 'destructiveGuard', secret: 'secretGuard', deferral: 'headlessDefer' };

const commands = new Set();
for (let tries = 0; commands.size < COUNT && tries < COUNT * 20; tries++) commands.add(generate());

const transitions = {};
const forms = Object.fromEntries(Object.keys(ALLOWED).map((name) => [name, 0]));
const outside = [];
for (const command of commands) {
  for (const [name, fn] of Object.entries(GUARDS)) {
    const before = decide(base[fn], command);
    const after = decide(head[fn], command);
    const row = `${name.padEnd(11)} ${before.padEnd(5)} -> ${after}`;
    transitions[row] = (transitions[row] ?? 0) + 1;
    if (RANK[after] >= RANK[before]) continue;
    const match = name === 'deferral' ? Object.entries(ALLOWED).find(([, { form }]) => form.test(command) && !(command.startsWith('cat') && runsItsFile(command))) : undefined;
    if (match && decide(base[fn], match[1].rest(command)) === 'allow') forms[match[0]]++;
    else outside.push(`${name} ${before} -> ${after}: ${JSON.stringify(command)}`);
  }
}

console.log(`base ${baseRef.slice(0, 10)}, head ${headRef ? headRef.slice(0, 10) : 'this checkout'}, seed ${SEED}, ${commands.size} distinct commands, 3 guards each\n`);
for (const [row, count] of Object.entries(transitions).sort()) {
  const [, before, , after] = row.split(/\s+/);
  const mark = RANK[after] < RANK[before] ? '  looser' : RANK[after] > RANK[before] ? '  stricter' : '';
  console.log(`${row.padEnd(30)} ${String(count).padStart(7)}${mark}`);
}
console.log('\nloosened, by form:');
for (const [name, count] of Object.entries(forms)) console.log(`${String(count).padStart(7)}  ${name}`);
console.log(`${String(outside.length).padStart(7)}  outside the allowed forms`);
for (const line of outside.slice(0, 20)) console.log(`         ${line}`);

const stopped = Object.entries(transitions).filter(([row]) => !/\sallow\s+->/.test(row)).reduce((sum, [, n]) => sum + n, 0);
const idle = Object.entries(forms).filter(([, count]) => count === 0).map(([name]) => name);
if (stopped === 0 || idle.length > 0) console.log(`\nproves nothing: ${stopped === 0 ? 'the base stopped no command' : `no command in the form ${idle.join(', ')}`}`);
const ok = outside.length === 0 && stopped > 0 && idle.length === 0;
console.log(ok ? '\nPASS' : '\nFAIL');
process.exit(ok ? 0 : 1);
