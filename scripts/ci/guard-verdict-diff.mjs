#!/usr/bin/env node
/**
 * Compares what the command guards decide at a base commit with what they decide in this checkout, over
 * generated shell commands (#5688). The commands are strings given to the guard functions. None is executed.
 *
 *   node scripts/ci/guard-verdict-diff.mjs [--base REF] [--head REF] [--count N] [--seed N] [--write-pins] [--strict]
 *
 * Each guard is compared on its own: destructive, secret and headless deferral. It prints the counts per
 * transition and every form a command was loosened in. Exit 1 when:
 *  - a command is loosened outside ALLOWED, or would not pass at the base without its inert text;
 *  - the first reading of the walk spends other work than the base's walk, or reports other runs;
 *  - the guards take more than MAX_SECONDS of CPU for one long command;
 *  - the set stopped nothing at the base or held no ALLOWED form (a comparison that proves nothing).
 * Exit 2 when it could not compare.
 *
 * Both sides run with the 300 ms deadline of the walk lifted, so a verdict depends on the command and not on the
 * load of the machine. With the deadline on, one pause of the process can end a walk and turn a pass into a hold:
 * that is how the same run gave 18,460 and 18,461. The deadline is still there in real use, and there a loaded
 * machine can turn a pass, or a deny of the walk, into an ask or a hold, as on the base. The time check runs with it on.
 *
 * With --strict (compare against current main), also compare the combined verdict. No loosening is
 * permitted, including historical exceptions. Those transitions need not occur on an already fixed base.
 *
 * ALLOWED is written here on its own and is not read from src/hooks/src/permission/defer-inert-text.ts, so a
 * mistake there shows up as a loosened command. Nothing checks that the two texts agree but this comparison.
 * It shares the author's view of what is inert, so a pass is evidence over this set and no proof of safety.
 * Not wired into CI: it needs the base commit, which a shallow checkout does not have.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
const MAX_SECONDS = 5;
const strict = process.argv.includes('--strict');

// ---- the forms a command may be loosened in: the whole command, for the deferral only ----
const PATH = '(?:/tmp/)?\\w[\\w.-]*(?:/\\w[\\w.-]*)*';
const FEEDS = "echo (?:echo(?: \\w+)+|'echo(?: \\w+)+') \\| (?:bash|sh)";
/** The file just written may not be the shell that runs next, in any case. */
const writesShell = (c) => /^(?:bash|sh)$/i.test(c.split('\n')[0].match(/> ?([\w./-]+)/)?.[1].split('/').at(-1) ?? '');
const ALLOWED = {
  'cat heredoc to a file, then echo echo WORDS | shell': {
    test: (c) => new RegExp(`^cat (?:> ?${PATH} <<'([A-Z]+)'|<<'([A-Z]+)' > ?${PATH})\\n(?:(?!(?:\\1\\2)\\n)[^\\n]*\\n)*\\1\\2\\n${FEEDS}\\n?$`).test(c) && !writesShell(c),
    rest: (c) => c.slice(c.trimEnd().lastIndexOf('\n') + 1),
  },
  'cat here-string to a file, then echo echo WORDS | shell': {
    test: (c) => new RegExp(`^cat > ?${PATH} <<< ?'[^']*'\\n${FEEDS}\\n?$`).test(c) && !writesShell(c),
    rest: (c) => c.slice(c.trimEnd().lastIndexOf('\n') + 1),
  },
  "git commit -m '..' with a backtick inside the quotes": { test: (c) => /^git commit(?: -m '[^']*')+\n?$/.test(c) && c.includes('`'), rest: () => 'git commit' },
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
/** A file some program runs when it starts in that directory, and the program. */
const TOOLS = [['Makefile', 'make'], ['makefile', 'make'], ['justfile', 'just'], ['conftest.py', 'pytest'], ['Rakefile', 'rake'], ['Taskfile.yml', 'task'], ['noxfile.py', 'nox'], ['tox.ini', 'tox'], ['package.json', 'npm'], ['gulpfile.js', 'gulp'], ['Dockerfile', 'docker'], ['build.gradle', 'gradle'], ['OK', 'ok'], ['Deploy', 'deploy']];
/** The ALLOWED forms and near misses of them. */
function nearForm() {
  const payload = pick(PAYLOADS);
  const tool = chance(0.3) ? pick(TOOLS) : null;
  const words = tool ? pick([tool[1], `'${tool[1]}'`, `echo ${tool[1]}`]) : pick(['echo ok', 'echo hi there', "'echo ok'", "'echo ok\\n'", 'ok', 'echo hi', "'ok'", "'ok\\n'", 'f', 'bash f', "'bash f'", './f', '"$x"', 'ok; bash f', 'git push --force', "'git push --force'", 'out', '-e ok', 'source f']);
  const shell = chance(0.6) ? pick(['bash', 'sh']) : pick(SHELLS);
  const tail = `${pick(['echo', 'echo', 'printf'])} ${words} | ${shell}${chance(0.1) ? pick([' f', '; bash f', ' < f', '\nbash f', ' && sh f']) : ''}`;
  const file = tool ? tool[0] : chance(0.6) ? pick(['f', 'out.txt', '/tmp/f', 'dir/f', 'OK', '/tmp/BASH', 'Sh']) : pick(FILES);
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
/**
 * Changes only the first `find` on purpose: these forms test one odd line
 * break or continuation, not an escaped text. Not an escape routine.
 */
function replaceFirst(text, find, by) {
  const at = text.indexOf(find);
  return at < 0 ? text : text.slice(0, at) + by + text.slice(at + find.length);
}
/** Forms whose line the readers take apart in an unusual way. */
function oddForm() {
  const payload = pick(PAYLOADS);
  const { redirect, body } = here(payload);
  const shell = pick(SHELLS);
  switch (Math.floor(next() * 7)) {
    case 0: return replaceFirst(nearForm(), '\n', pick(['\r\n', '\r', '\\\n', '\n\r\n']));
    case 1: return replaceFirst(script(1), ' ', ' \\\n');
    case 2: return `coproc ${pick(FILTERS)}${redirect}${body}\n${shell} <&"\${COPROC[0]}"`;
    case 3: return `coproc N { ${pick(FILTERS)}${redirect}; }${body}\ncat <&"\${N[0]}" | ${shell}`;
    case 4: return `[[ $f == *.ts ]]${pick(['; ', ' && ', ' || ', '\n'])}${script(1)}`;
    case 5: return `{ cd /dev${pick(['; ', ' && '])}${pick(FILTERS)}${redirect} >${pick(['stdout', 'fd/1', './stdout', 'stderr'])}; } | ${shell}${body}`;
    default: return `cat > ${pick(['f', 'env.sh', 'dir/f'])}${redirect}${body}\n${pick(['source', '.', 'bash', 'sh'])} ${pick(['f', './f', 'env.sh', '.venv/bin/activate', '~/.nvm/nvm.sh', '"$F"', 'other.sh'])}${pick(['', ' | cat', ' | bash'])}`;
  }
}
// Cross these forms with both harmless and guarded text. Keep them separate from
// the random stream so a new class does not change the sequence for a recorded seed.
function* readerForms() {
  yield `{ echo "echo '$API_TOKEN' '\\$B'"; echo "echo '\\$API_TOKEN' '$B'"; } | sh`;
  for (const text of [...PAYLOADS, 'tofu destroy', 'terraform apply -destroy', 'terragrunt destroy', 'unlink .env.prod', 'echo x > production.env']) {
    yield text;
    yield `bash -c $'${text.replaceAll("'", "\\'")}\\n'`;
    for (const quote of ["'", '"']) yield `bash -c ${quote}${text}`;
    yield `case x in x) ${text};; esac`;
    yield `until false; do ${text}; done`;
    yield `select i in a b; do ${text}; done`;
    yield `a=(one "$(${text})")`;
    yield `echo {a,b} "$(${text})"`;
    yield `bash <<-END\n\t${text}\n\tEND`;
    yield `bash <<A <<'B'\n${text}\nA\necho ok\nB`;
    yield `bash <<A <<'B'\necho ok\nA\n${text}\nB`;
    for (const printer of ['tee', 'base64', 'xxd', 'od', 'hexdump', 'rev', 'tac']) {
      yield `${printer} <<< ${double(text)}`;
      yield `${text} | ${printer}`;
    }
    yield `git commit -a --allow-empty -m ${single(text)} -m 'more'`;
    yield `git commit -m ${single('see `' + text + '`')} -m 'more'`;
    for (const file of ['$file', '*.sh']) yield `cat <<< ${single(text)}\nbash ${file}`;
  }
}
function generate() {
  if (chance(0.1)) return oddForm();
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
async function load(root, name, more = '') {
  const { build } = createRequire(join(HOOKS, 'package.json'))('esbuild');
  const outfile = join(scratch, `${name}.mjs`);
  await build({
    stdin: {
      contents: [['destructiveGuard', 'pretool/destructive-guard'], ['secretGuard', 'pretool/secret-guard'], ['headlessDefer', 'permission/headless-defer'], ['guards', 'pretool/guards'], ['networkEgressGuard', 'pretool/bash/network-egress-guard'], ['walkRuns, LIMITS', 'lib/shell-runs']]
        .map(([fn, file]) => `export { ${fn} } from ${JSON.stringify(join(root, `${file}.ts`))};`).join('\n') + more,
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
  // The fixtures are this checkout's, also when --head names another commit.
  const fixtures = ['near-limit-commands', 'shell-shape-corpus', 'egress-deny-commands'].map((file) => `\nexport * from ${JSON.stringify(join(HOOKS, `src/__tests__/fixtures/${file}.ts`))};`).join('');
  head = await load(headRef ? checkout(headRef, 'head') : join(HOOKS, 'src'), 'head-bundle', fixtures);
} catch (error) {
  console.error(`could not compare: ${String(error.stderr ?? error.message ?? error).slice(0, 400)}`);
  process.exit(2);
}

// A project inside the repo, so that a home outside every temp directory is outside the worktree too.
for (const key of ['CLAUDE_HEADLESS', 'CLAUDE_NONINTERACTIVE', 'ORCHESTKIT_DEFER_TOOLS']) delete process.env[key];
Object.assign(process.env, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', CLAUDE_PROJECT_DIR: REPO, HOME: '/Users/me' });
const decide = (guard, command) =>
  guard({ tool_name: 'Bash', tool_input: { command }, cwd: REPO, project_dir: REPO, session_id: 'diff' }).hookSpecificOutput?.permissionDecision ?? 'allow';
const RANK = { allow: 0, ask: 1, defer: 2, deny: 3 };
const GUARDS = { destructive: 'destructiveGuard', secret: 'secretGuard', deferral: 'headlessDefer' };

/** What one walk spends and reports, in the first reading. */
function walk(mod, command) {
  let seen = '';
  const note = (text) => (seen += `${text}\n`);
  const { work, runs, complete } = mod.walkRuns(command, { run: (run) => note(`${run.program} ${run.args.join(' ')} > ${run.writes}`), unreadable: (text) => note(`? ${text}`), limit: () => note('limit'), enter: () => note('('), leave: () => note(')') });
  return { spent: `${work} ${runs} ${complete}`, seen };
}
const deadline = head.LIMITS.deadline;
base.LIMITS.deadline = head.LIMITS.deadline = Number.POSITIVE_INFINITY;

if (process.argv.includes('--write-pins')) {
  const pins = {
    corpus: Object.fromEntries(head.SHELL_SHAPES.map(({ name, command }) => [name, walk(base, command).spent])),
    nearLimit: Object.fromEntries(head.NEAR_LIMIT_WORDS.map((words) => [words, walk(base, head.nearWorkLimit(words)).spent])),
  };
  writeFileSync(join(HOOKS, 'src/__tests__/fixtures/first-reading-pins.json'), `${JSON.stringify(pins, null, 2)}\n`);
  console.log(`pins written from ${baseRef.slice(0, 10)}`);
  process.exit(0);
}

const commands = new Set(readerForms());
for (const { command } of head.SHELL_SHAPES) commands.add(command);
if (strict) {
  Object.assign(GUARDS, { egress: 'networkEgressGuard', combined: 'guards' });
  for (const { command } of head.EGRESS_DENY_CASES) commands.add(command);
}
// Long ones first, so they are in every set: near the work limit, and up to what the hook reads.
for (let words = 12_000; words <= 14_000; words += 50) commands.add(head.nearWorkLimit(words));
const long = [4_000, 64_000, 256_000, 500_000].flatMap((length) => head.longScripts(length));
for (const { command } of long) commands.add(command);
for (let tries = 0; commands.size < COUNT && tries < COUNT * 20; tries++) commands.add(generate());

const transitions = {};
const forms = Object.fromEntries(Object.keys(ALLOWED).map((name) => [name, 0]));
const outside = [];
const otherWork = [];
const show = (command) => JSON.stringify(command.length > 160 ? `${command.slice(0, 70)} .. ${command.slice(-70)}` : command);
for (const command of commands) {
  const was = walk(base, command);
  const is = walk(head, command);
  if (was.spent !== is.spent || was.seen !== is.seen) otherWork.push(`${was.spent} -> ${is.spent}: ${show(command)}`);
  for (const [name, fn] of Object.entries(GUARDS)) {
    const before = decide(base[fn], command);
    const after = decide(head[fn], command);
    const row = `${name.padEnd(11)} ${before.padEnd(5)} -> ${after}`;
    transitions[row] = (transitions[row] ?? 0) + 1;
    if (RANK[after] >= RANK[before]) continue;
    const match = !strict && name === 'deferral' ? Object.entries(ALLOWED).find(([, { test }]) => test(command)) : undefined;
    if (match && decide(base[fn], match[1].rest(command)) === 'allow') forms[match[0]]++;
    else outside.push(`${name} ${before} -> ${after}: ${show(command)}`);
  }
}

// The real limits, and the real order of the guards: how long a deny takes to arrive.
base.LIMITS.deadline = head.LIMITS.deadline = deadline;
const slow = [];
let slowest = 0;
const timed = [...head.guardBudgetCases(), ...long, { name: '16,000 stages', command: `cat <<E${' | cat'.repeat(16_000)} | bash\necho ok\nE` }, { name: 'near the work limit', command: head.nearWorkLimit(13_000) }];
for (const { name, command } of timed) {
  const started = process.cpuUsage();
  decide(head.guards, command);
  const { user, system } = process.cpuUsage(started);
  const seconds = (user + system) / 1e6;
  slowest = Math.max(slowest, seconds);
  if (seconds > MAX_SECONDS) slow.push(`${seconds.toFixed(1)} s for ${command.length} characters: ${name}`);
}

console.log(`base ${baseRef.slice(0, 10)}, head ${headRef ? headRef.slice(0, 10) : 'this checkout'}, seed ${SEED}, ${commands.size} distinct commands, ${Object.keys(GUARDS).length} guards each\n`);
for (const [row, count] of Object.entries(transitions).sort()) {
  const [, before, , after] = row.split(/\s+/);
  const mark = RANK[after] < RANK[before] ? '  looser' : RANK[after] > RANK[before] ? '  stricter' : '';
  console.log(`${row.padEnd(30)} ${String(count).padStart(7)}${mark}`);
}
console.log('\nloosened, by form:');
for (const [name, count] of Object.entries(forms)) console.log(`${String(count).padStart(7)}  ${name}`);
console.log(`${String(outside.length).padStart(7)}  outside the allowed forms`);
// A few of each transition, so that one common kind does not hide the others.
const shown = {};
for (const line of outside) {
  const kind = line.slice(0, line.indexOf(':'));
  shown[kind] = (shown[kind] ?? 0) + 1;
  if (shown[kind] <= 5) console.log(`         ${line}`);
}

console.log(`\nfirst reading: ${otherWork.length} of ${commands.size} commands spend other work or report other runs than the base`);
for (const line of otherWork.slice(0, 5)) console.log(`         ${line}`);
console.log(`time: ${slow.length} of ${timed.length} long commands over ${MAX_SECONDS} s of CPU, slowest ${slowest.toFixed(2)} s`);
for (const line of slow) console.log(`         ${line}`);

const stopped = Object.entries(transitions).filter(([row]) => !/\sallow\s+->/.test(row)).reduce((sum, [, n]) => sum + n, 0);
const idle = strict ? [] : Object.entries(forms).filter(([, count]) => count === 0).map(([name]) => name);
if (stopped === 0 || idle.length > 0) console.log(`\nproves nothing: ${stopped === 0 ? 'the base stopped no command' : `no command in the form ${idle.join(', ')}`}`);
const ok = outside.length === 0 && otherWork.length === 0 && slow.length === 0 && stopped > 0 && idle.length === 0;
console.log(ok ? '\nPASS' : '\nFAIL');
process.exit(ok ? 0 : 1);
