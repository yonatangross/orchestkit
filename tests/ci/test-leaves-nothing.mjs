#!/usr/bin/env node
// A test started by one of the runners runs for real, and leaves nothing in the temp folder when
// it ends or is stopped halfway.
//
// Every case gets its own empty box as TMPDIR and looks into it afterwards. The cases run the
// real scripts/ci/in-own-temp.mjs and the real runners. Every command is a script file that gets
// its paths from the fixture, never a path written into the text of a `bash -c`.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownTemp } from '../fixtures/own-temp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const wrapper = path.join(root, 'scripts/ci/in-own-temp.mjs');
const engine = path.join(root, 'scripts/ci/run-tests.sh');
const work = realpathSync(ownTemp('ork-nothing-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
let failed = 0;
async function check(name, fn) {
  const box = mkdtempSync(path.join(work, 'c'));
  const tmp = path.join(box, 't');
  mkdirSync(tmp);
  const env = { ...process.env, TMPDIR: tmp, BOX: box };
  symlinkSync(path.join(root, 'tests/fixtures/test-helpers.sh'), path.join(box, 'helpers.sh'));
  // script(text): a file in the box, so that no command text is ever built from a path
  let scripts = 0;
  const script = (text) => file(path.join(box, `script-${scripts += 1}.sh`), text);
  try {
    await fn({ box, tmp, env, script, left: () => readdirSync(tmp).filter((n) => !n.startsWith('node-compile-cache')) });
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL: ${name}\n        ${String(err.message).split('\n').join('\n        ')}`);
  }
}
// Wrapped fixtures cannot inherit arbitrary paths or desired exit codes.
// Resolve their box from the script location, also through a linked checkout.
function file(where, text) {
  if (where.endsWith('.sh')) {
    const [boxName] = path.relative(work, where).split(path.sep);
    const up = path.relative(path.dirname(where), path.join(work, boxName)) || '.';
    text = `BOX="$(cd "$(dirname "$0")/${up}" && pwd -P)"\n${text}`;
  }
  mkdirSync(path.dirname(where), { recursive: true });
  writeFileSync(where, text);
  return where;
}
const run = (command, args, options) => spawnSync(command, args, { encoding: 'utf8', timeout: 60_000, ...options });

/** Start command in its own group, wait until it wrote box/ready, signal it, wait for the end. */
async function stopHalfway(command, args, { box, env, signal, group }) {
  const child = spawn(command, args, { env, detached: true, stdio: 'ignore' });
  const ended = new Promise((resolve) => child.on('exit', (code, by) => resolve({ code, by })));
  for (let i = 0; !existsSync(path.join(box, 'ready')); i += 1) {
    assert.ok(i < 1500, 'the command never got to the point where it could be stopped');
    await sleep(20);
  }
  process.kill(group ? -child.pid : child.pid, signal);
  const result = await Promise.race([ended, sleep(20_000).then(() => null)]);
  if (!result) child.kill('SIGKILL'); // the wrapper's group goes with it
  assert.ok(result, `still running 20 s after ${signal}`);
  return result;
}
/** Does the process that writes box/<name> still run? A dead one can stay in the process table. */
async function beats(box, name) {
  const size = () => statSync(path.join(box, name)).size;
  const before = size();
  await sleep(400);
  return size() > before;
}

// A test with the reported fault: it loads the helper, then sets an EXIT trap of its own.
const ownTrap = `#!/usr/bin/env bash
set -euo pipefail
source "$BOX/helpers.sh"
trap 'true' EXIT
mktemp -d "\${TMPDIR:-/tmp}/forgotten.XXXXXX" >/dev/null
`;
const beat = (name) => `while :; do echo x >> "$BOX/${name}"; sleep 0.05; done`;
// The background loop ignores INT: a shell starts every background job of a script that way.
// Both loops have written once before ready: a signal right after it must still find both files.
const halfway = `${ownTrap}( ${beat('background')} ) &
( while [ ! -s "$BOX/background" ]; do sleep 0.02; done; echo x >> "$BOX/foreground"; touch "$BOX/ready"; ${beat('foreground')} )
`;

console.log('=== a wrapped test runs, and leaves nothing behind ===');

// ---- the wrapper ----
await check('wrapper: private empty home, no caller credentials or tool settings', ({ box, env, left }) => {
  const parent = path.join(box, 'parent');
  mkdirSync(parent);
  writeFileSync(path.join(parent, 'canary'), 'synthetic');
  const keys = ['GH_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
    'XDG_CONFIG_HOME', 'DOCKER_CONFIG', 'NPM_CONFIG_USERCONFIG', 'GIT_CONFIG_KEY_1', 'UNLISTED_CANARY'];
  const child = file(path.join(box, 'check.mjs'), `import { readdirSync } from 'node:fs';
import { join } from 'node:path';
const e = process.env;
if (e.HOME !== join(e.TMPDIR, 'home') || readdirSync(e.HOME).length) process.exit(1);
if (process.argv.slice(2).some(key => key in e)) process.exit(2);
if (e.GIT_CONFIG_GLOBAL !== '/dev/null' || e.GIT_CONFIG_NOSYSTEM !== '1' ||
    e.GIT_CONFIG_COUNT !== '1' || e.GIT_CONFIG_KEY_0 !== 'credential.helper' ||
    e.GIT_CONFIG_VALUE_0 !== '' || e.GIT_TERMINAL_PROMPT !== '0' || e.GIT_ASKPASS !== '/usr/bin/false') process.exit(3);
if (e.ORK_AUDIT_MODE !== 'change' || e.ORK_AUDIT_BASE !== 'fixture') process.exit(4);
if (e.PYTHONUSERBASE !== ${JSON.stringify(path.join(box, 'python-user'))}) process.exit(5);
`);
  const r = run('node', [wrapper, 'node', child, ...keys], { env: {
    ...env, HOME: parent, ...Object.fromEntries(keys.map(key => [key, 'synthetic'])),
    PYTHONUSERBASE: path.join(box, 'python-user'),
    GIT_CONFIG_COUNT: '2', GIT_ASKPASS: 'synthetic', ORK_AUDIT_MODE: 'change', ORK_AUDIT_BASE: 'fixture',
  } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(left(), []);
});
await check('wrapper: Python lookup failure warns and still runs the command', ({ box, env, left }) => {
  const python = file(path.join(box, 'python3'), '#!/bin/sh\nexit 9\n');
  chmodSync(python, 0o755);
  const r = run(process.execPath, [wrapper, process.execPath, '-e', 'console.log("child ran")'], {
    env: { ...env, PATH: `${box}:${env.PATH}` },
  });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /in-own-temp: python3 gave no user package folder/);
  assert.equal(r.stdout, 'child ran\n');
  assert.deepEqual(left(), []);
});
await check('wrapper: status, arguments, working folder and stdin are the command\'s own', ({ box, env, left, script }) => {
  const s = script('touch "$TMPDIR/x"; cat; printf "|%s" "$PWD" "$@"; exit 7\n');
  const r = run('node', [wrapper, 'bash', s, 'a b', '', '*'], { cwd: box, env, input: 'in' });
  assert.equal(r.status, 7, r.stderr);
  assert.equal(r.stdout, `in|${box}|a b||*`);
  assert.equal(r.stderr, '');
  assert.deepEqual(left(), []);
});
await check('wrapper: a command killed by a signal gives 128 + n, a missing one 127, no command 64', ({ env, left, script }) => {
  assert.equal(run('node', [wrapper, 'bash', script('kill -KILL $$\n')], { env }).status, 137);
  assert.equal(run('node', [wrapper, 'no-such-command-here'], { env }).status, 127);
  assert.equal(run('node', [wrapper], { env }).status, 64);
  assert.deepEqual(left(), []);
});
await check('wrapper: no temp folder means the command does not run', ({ box, env }) => {
  const r = run('node', [wrapper, 'touch', path.join(box, 'ran')], { env: { ...env, TMPDIR: path.join(box, 'absent') } });
  assert.equal(r.status, 73);
  assert.equal(existsSync(path.join(box, 'ran')), false);
});
await check('wrapper: TMPDIR keeps the caller\'s spelling and grows by at most 11 bytes', ({ box, tmp, env, script }) => {
  const alias = path.join(box, 'alias');
  symlinkSync(tmp, alias);
  const r = run('node', [wrapper, 'bash', script('printf %s "$TMPDIR"\n')], { env: { ...env, TMPDIR: alias } });
  assert.equal(path.dirname(r.stdout), alias);
  assert.ok(r.stdout.length - alias.length <= 11, r.stdout);
});
for (const [signal, group] of [['SIGTERM', true], ['SIGTERM', false], ['SIGINT', true], ['SIGINT', false]]) {
  await check(`wrapper: ${signal} to ${group ? 'the group' : 'the wrapper alone'} stops everything and leaves nothing`, async ({ box, env, left, script }) => {
    const end = await stopHalfway('node', [wrapper, 'bash', script(halfway)], { box, env, signal, group });
    assert.equal(end.by, signal, 'the wrapper must end by the signal, not with a result');
    assert.deepEqual(left(), []);
    assert.equal(await beats(box, 'foreground'), false, 'the foreground process still runs');
    assert.equal(await beats(box, 'background'), false, 'the background process still runs');
  });
}
await check('wrapper: a KILL of the wrapper stops the command too', async ({ box, env, script }) => {
  await stopHalfway('node', [wrapper, 'bash', script(halfway)], { box, env, signal: 'SIGKILL', group: false });
  await sleep(200);
  assert.equal(await beats(box, 'background'), false);
});
await check('wrapper: a stop signals only its own group, a process outside of it runs on', async ({ box, env, left, script }) => {
  // Started by the command, but in a group of its own: from outside it could be anybody's.
  const outside = file(path.join(box, 'outside.mjs'), `import { appendFileSync, existsSync } from 'node:fs';
const end = Date.now() + 20000;
setInterval(() => { appendFileSync(new URL('outside', import.meta.url), 'x'); if (existsSync(new URL('enough', import.meta.url)) || Date.now() > end) process.exit(0); }, 50);\n`);
  const starter = file(path.join(box, 'starter.mjs'), `import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
spawn(process.execPath, [process.argv[2]], { detached: true, stdio: 'ignore' });
setInterval(() => { if (existsSync(new URL('outside', import.meta.url))) writeFileSync(new URL('ready', import.meta.url), ''); }, 20);\n`);
  await stopHalfway('node', [wrapper, 'node', starter, outside], { box, env, signal: 'SIGTERM', group: false });
  const running = await beats(box, 'outside');
  writeFileSync(path.join(box, 'enough'), '');
  assert.equal(running, true, 'a process that is not provably ours was stopped');
  assert.deepEqual(left(), []);
});

// ---- the delete touches only the folder that was made ----
await check('delete: a read-only folder is removed and the status is kept', ({ env, left, script }) => {
  const r = run('node', [wrapper, 'bash', script('mkdir "$TMPDIR/ro"; touch "$TMPDIR/ro/f"; chmod 555 "$TMPDIR/ro"; exit 3\n')], { env });
  assert.equal(r.status, 3, r.stderr);
  assert.deepEqual(left(), []);
});
await check('delete: a TMPDIR that ends in "/." or is a link is cleaned as well', ({ box, tmp, env, left }) => {
  symlinkSync(tmp, path.join(box, 'alias'));
  for (const spelling of [`${tmp}/.`, `${tmp}/`, path.join(box, 'alias')]) {
    assert.equal(run('node', [wrapper, 'true'], { env: { ...env, TMPDIR: spelling } }).status, 0);
    assert.deepEqual(left(), [], spelling);
  }
});
await check('wrapper: a TMPDIR like link/.. gives the command a folder that exists', ({ box, tmp, env, left, script }) => {
  mkdirSync(path.join(tmp, 'sub/deep'), { recursive: true });
  symlinkSync(path.join(tmp, 'sub/deep'), path.join(box, 'link'));
  const r = run('node', [wrapper, 'bash', script('echo hello > "$TMPDIR/file" && cat "$TMPDIR/file"\n')], { env: { ...env, TMPDIR: `${box}/link/..` } });
  assert.equal(r.stdout, 'hello\n', r.stderr);
  assert.equal(r.status, 0);
  assert.deepEqual(readdirSync(path.join(tmp, 'sub')), ['deep']);
  assert.deepEqual(left(), ['sub']);
});
await check('delete: the exit handler of own-temp.mjs removes its folder, and not another one at its path', ({ box, env, left }) => {
  const child = file(path.join(box, 'child.mjs'), `import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
const { ownTemp } = await import(process.argv[2]);
const made = ownTemp('named-');
writeFileSync(made + '/x', '');
if (process.argv[3] === 'replace') {
  renameSync(made, process.env.BOX + '/moved');
  mkdirSync(made);
  writeFileSync(made + '/marker', '');
}
process.exitCode = 6;\n`);
  const fixture = path.join(root, 'tests/fixtures/own-temp.mjs');
  assert.equal(run('node', [child, fixture, 'keep'], { env }).status, 6);
  assert.deepEqual(left(), []);
  const r = run('node', [child, fixture, 'replace'], { env });
  assert.equal(r.status, 6, r.stderr);
  assert.equal(left().length, 1);
  assert.match(left()[0], /^named-/);
  assert.deepEqual(readdirSync(path.join(env.TMPDIR, left()[0])), ['marker']);
  assert.match(r.stderr, /nothing was removed/);
});
await check('delete: another folder at the old path is not removed and not changed', ({ box, env, script }) => {
  const r = run('node', [wrapper, 'bash', script('mv "$TMPDIR" "$BOX/moved"; mkdir "$TMPDIR"; touch "$TMPDIR/marker"; chmod 500 "$TMPDIR"; echo "$TMPDIR" > "$BOX/path"; exit 3\n')], { env });
  const replaced = readFileSync(path.join(box, 'path'), 'utf8').trim();
  assert.equal(r.status, 3);
  assert.deepEqual(readdirSync(replaced), ['marker']);
  assert.equal(statSync(replaced).mode & 0o777, 0o500);
  chmodSync(replaced, 0o700);
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.match(r.stderr, /not the folder made here any more; nothing was removed/);
});
await check('delete: a parent that now leads somewhere else is not followed', ({ box, env, script }) => {
  const r = run('node', [wrapper, 'bash', script(`name="$(basename "$TMPDIR")"
mkdir -p "$BOX/other/$name"; touch "$BOX/other/$name/marker"
mv "$BOX/t" "$BOX/t-moved"; ln -s "$BOX/other" "$BOX/t"; echo "$name" > "$BOX/name"; exit 3\n`)], { env });
  assert.equal(r.status, 3);
  const name = readFileSync(path.join(box, 'name'), 'utf8').trim();
  assert.deepEqual(readdirSync(path.join(box, 'other', name)), ['marker']);
  assert.match(r.stderr, /nothing was removed/);
});
await check('delete: refuses empty, "/", TMPDIR itself, a parent, a neighbour, a link and a plain file', async ({ tmp }) => {
  const { makeOwn, removeOwn } = await import(path.join(root, 'scripts/ci/own-temp-folder.mjs'));
  const own = makeOwn(tmp);
  const neighbour = path.join(tmp, 'ork.abcdef');
  mkdirSync(neighbour);
  symlinkSync(own.folder, path.join(tmp, 'ork.LINKED'));
  file(path.join(tmp, 'ork.AFILE1'), 'x');
  // Each record claims the identity of the real folder, so a refusal is about the path alone.
  for (const folder of ['', '/', tmp, path.dirname(tmp), neighbour, path.join(tmp, 'ork.LINKED'), path.join(tmp, 'ork.AFILE1')]) {
    assert.equal(removeOwn({ ...own, folder }), false, `accepted ${JSON.stringify(folder)}`);
  }
  for (const wrong of [{ parent: '' }, { parent: '/' }, { parentId: '0:0' }, { folderId: undefined }]) assert.equal(removeOwn({ ...own, ...wrong }), false);
  assert.equal(removeOwn(undefined), false);
  assert.equal(readdirSync(tmp).length, 4);
  assert.equal(removeOwn(own), true, 'control: its own folder is removed');
  assert.equal(existsSync(own.folder), false);
});

// ---- the runners ----
/** A small checkout with the real runners and one test file per category that is used here. */
function checkout(box, tests) {
  const tree = path.join(box, 'tree');
  for (const [name, text] of Object.entries(tests)) file(path.join(tree, name), text);
  mkdirSync(path.join(tree, 'scripts/ci'), { recursive: true });
  mkdirSync(path.join(tree, 'tests/security'), { recursive: true });
  const parts = readdirSync(path.join(root, 'scripts/ci')).filter((n) => /^(run-tests\.sh|(in-)?own-temp.*\.mjs)$/.test(n)).map((n) => `scripts/ci/${n}`);
  for (const name of [...parts, 'tests/run-all-tests.sh', 'tests/security/run-security-tests.sh']) copyFileSync(path.join(root, name), path.join(tree, name));
  writeFileSync(path.join(tree, 'tests/warnings-baselines.txt'), 'Integration=0\nExternal Installation=0\n');
  return tree;
}
for (const [name, args] of [
  ['run-tests.sh', ['scripts/ci/run-tests.sh', 'tests/integration', '--verbose']],
  ['run-security-tests.sh', ['tests/security/run-security-tests.sh']],
  ['run-all-tests.sh', ['tests/run-all-tests.sh', '--integration']],
]) {
  await check(`${name}: a failing test runs and is red, also through a linked checkout that node does not resolve`, ({ box, env, left }) => {
    const text = 'echo RAN >> "$BOX/ran"\nexit "$(cat "$BOX/want")"\n';
    const tree = checkout(box, { 'tests/integration/test-one.sh': text, 'tests/security/test-one.sh': text });
    const alias = path.join(box, 'alias');
    symlinkSync(tree, alias);
    for (const [cwd, options] of [[tree, ''], [alias, ''], [alias, '--preserve-symlinks-main'], [alias, '--preserve-symlinks --preserve-symlinks-main']]) {
      for (const want of [7, 0]) {
        rmSync(path.join(box, 'ran'), { force: true });
        writeFileSync(path.join(box, 'want'), String(want));
        const r = run('bash', [path.join(cwd, args[0]), ...args.slice(1)], { cwd, env: { ...env, PWD: cwd, NODE_OPTIONS: options } });
        const where = `${path.basename(cwd)} NODE_OPTIONS="${options}" want=${want}\n${r.stdout}${r.stderr}`;
        assert.equal(existsSync(path.join(box, 'ran')) && readFileSync(path.join(box, 'ran'), 'utf8'), 'RAN\n', `the test did not run: ${where}`);
        assert.equal(r.status, want === 0 ? 0 : 1, where);
      }
    }
    // The security runner keeps the full log of a failed test on purpose: one per red run.
    const logs = left().filter((n) => n.startsWith('ork-sec-'));
    assert.equal(logs.length, name === 'run-security-tests.sh' ? 4 : 0);
    assert.deepEqual(left().filter((n) => !logs.includes(n)), []);
  });
}
await check('run-tests.sh: a shell and a node test that forget their folders leave nothing, results stay', ({ box, env, left }) => {
  const suite = path.join(box, 'suite');
  file(path.join(suite, 'test-trap.sh'), ownTrap);
  file(path.join(suite, 'test-red.sh'), `${ownTrap}exit 5\n`);
  file(path.join(suite, 'test-node.mjs'), "import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; mkdtempSync(tmpdir() + '/forgotten-');");
  const r = run('bash', [engine, suite, '--verbose'], { env });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /test-red\.sh \(\d+s\) - exit code: 5/);
  assert.match(r.stdout, /Passed: \S*2\D/);
  assert.deepEqual(left(), []);
});
for (const [signal, group] of [['SIGTERM', true], ['SIGTERM', false], ['SIGINT', true]]) {
  await check(`run-tests.sh: stopped halfway by ${signal} to ${group ? 'the group' : 'the runner alone'}, it leaves nothing and starts no further test`, async ({ box, env, left }) => {
    const suite = path.join(box, 'suite');
    file(path.join(suite, 'test-a.sh'), halfway);
    file(path.join(suite, 'test-b.sh'), 'touch "$BOX/second"\n');
    const end = await stopHalfway('bash', [engine, suite, '--verbose'], { box, env, signal, group });
    assert.equal(end.by, signal, 'a stopped run must not end with a result');
    assert.deepEqual(left(), []);
    assert.equal(await beats(box, 'background'), false);
    assert.equal(existsSync(path.join(box, 'second')), false);
  });
}
await check('run-all-tests.sh: stopped halfway by SIGINT, it leaves nothing and starts no further category', async ({ box, env, left }) => {
  const tree = checkout(box, { 'tests/integration/test-a.sh': halfway, 'tests/external/test-b.sh': 'touch "$BOX/second"\n' });
  const end = await stopHalfway('bash', [path.join(tree, 'tests/run-all-tests.sh'), '--integration'], { box, env, signal: 'SIGINT', group: true });
  assert.equal(end.code, 130);
  assert.deepEqual(left(), []);
  assert.equal(existsSync(path.join(box, 'second')), false);
});

// ---- test files that clean up after themselves when they are run directly ----
await check('test-helpers.sh: loading it starts nothing again and keeps stderr', ({ box, env, left, script }) => {
  const r = run('bash', [script('echo run >> "$BOX/runs"\nsource "$BOX/helpers.sh" 2>/dev/null\necho visible >&2\nexit 4\n'), 'a'], { env });
  assert.equal(r.status, 4);
  assert.equal(r.stderr, 'visible\n');
  assert.equal(readFileSync(path.join(box, 'runs'), 'utf8'), 'run\n');
  assert.deepEqual(left(), []);
});
for (const name of ['tests/skills/functional/test-memory-native.mjs', 'tests/ci/test-skill-autobuild-api-commit.mjs']) {
  await check(`direct: ${path.basename(name)} leaves nothing`, ({ env, left }) => {
    const r = run('node', [path.join(root, name)], { env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(left(), []);
  });
}

// ---- the release gate script, with a stub gh so that it makes all of its files ----
const gate = path.join(root, 'scripts/ci/rp-diff-gate-decision.sh');
function gateEnv({ box, env }, before = '') {
  const gh = file(path.join(box, 'bin/gh'), `#!/usr/bin/env bash
${before}case "$2" in
  */files*) name=files ;; */commits*) name=commits ;; */events*) name=events ;; *) name=pr ;;
esac
cat "$FIXTURES/rp-diff-gate-$name-5463.json"
`);
  chmodSync(gh, 0o755);
  return {
    ...env, FIXTURES: path.join(root, 'tests/ci/fixtures'), PATH: `${path.join(box, 'bin')}:${env.PATH}`, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '5463',
    HEAD_REF: ['release-please', 'branches', 'main'].join('--'), HEAD_SHA: 'a'.repeat(40), PR_AUTHOR: 'orchestkit-release-bot[bot]',
  };
}
await check('release gate: reads everything through gh, decides skip=true and leaves nothing', (c) => {
  const r = run('bash', [gate], { env: gateEnv(c) });
  assert.equal(r.stdout, 'skip=true\n', r.stderr);
  assert.deepEqual(c.left(), []);
});
await check('release gate: stopped halfway, it leaves nothing', async (c) => {
  const end = await stopHalfway('bash', [gate], { ...c, env: gateEnv(c, 'touch "$BOX/ready"; sleep 5\n'), signal: 'SIGTERM', group: true });
  assert.notEqual(end.code, 0);
  assert.deepEqual(c.left(), []);
});

console.log(`\n  Passed: ${passed}  Failed: ${failed}`);
process.exit(failed ? 1 : 0);
