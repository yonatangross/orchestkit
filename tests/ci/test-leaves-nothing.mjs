#!/usr/bin/env node
// A test run leaves nothing in the temp folder, when it ends and when it is stopped halfway.
//
// Every case gets its own empty box as TMPDIR and looks into it afterwards. The cases run the
// real scripts/ci/in-own-temp.mjs, scripts/ci/run-tests.sh and tests/fixtures/test-helpers.sh.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownTemp } from '../fixtures/own-temp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const wrapper = path.join(root, 'scripts/ci/in-own-temp.mjs');
const engine = path.join(root, 'scripts/ci/run-tests.sh');
const helpers = path.join(root, 'tests/fixtures/test-helpers.sh');
const work = realpathSync(ownTemp('ork-nothing-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
let failed = 0;
async function check(name, fn) {
  const box = mkdtempSync(path.join(work, 'c'));
  const tmp = path.join(box, 't');
  mkdirSync(tmp);
  // This test may itself run inside a wrapper; the cases must start from outside of one.
  const env = { ...process.env, TMPDIR: tmp, BOX: box, HELPERS: helpers };
  delete env.ORK_OWN_TEMP;
  try {
    await fn({ box, tmp, env, left: () => readdirSync(tmp).filter((n) => !n.startsWith('node-compile-cache')) });
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL: ${name}\n        ${String(err.message).split('\n').join('\n        ')}`);
  }
}
const file = (where, text) => { mkdirSync(path.dirname(where), { recursive: true }); writeFileSync(where, text); return where; };
const run = (cmd, args, options) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, ...options });

/** Start cmd in its own group, wait until it wrote box/ready, signal it, and wait for the end. */
async function stopHalfway(cmd, args, { box, env, signal, group }) {
  const child = spawn(cmd, args, { env, detached: true, stdio: 'ignore' });
  const ended = new Promise((resolve) => child.on('exit', (code, by) => resolve({ code, by })));
  try {
    for (let i = 0; !existsSync(path.join(box, 'ready')); i += 1) {
      assert.ok(i < 500, 'the command never got to the point where it could be stopped');
      await sleep(20);
    }
    process.kill(group ? -child.pid : child.pid, signal);
    const result = await Promise.race([ended, sleep(15_000).then(() => null)]);
    assert.ok(result, `still running 15 s after ${signal}`);
    return result;
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* silent: the group is gone, as it should be */ }
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// A test with the reported fault: it loads the helper, then sets an EXIT trap of its own.
const ownTrap = `#!/usr/bin/env bash
set -euo pipefail
source "$HELPERS"
trap 'true' EXIT
mktemp -d "\${TMPDIR:-/tmp}/forgotten.XXXXXX" >/dev/null
`;
const halfway = `${ownTrap}bash -c 'echo $$ > "$BOX/grandchild"; touch "$BOX/ready"; exec sleep 60'\n`;

console.log('=== a test run leaves nothing behind ===');

// ---- the wrapper ----
await check('wrapper: status, arguments, working folder and stdin are the command\'s own', ({ box, env, left }) => {
  const r = run('node', [wrapper, 'bash', '-c', 'touch "$TMPDIR/x"; cat; printf "|%s" "$PWD" "$@"; exit 7', 'name', 'a b', '', '*'], { cwd: box, env, input: 'in' });
  assert.equal(r.status, 7, r.stderr);
  assert.equal(r.stdout, `in|${box}|a b||*`);
  assert.deepEqual(left(), []);
});
await check('wrapper: a command killed by a signal gives 128 + n, a missing one 127, no command 64', ({ env, left }) => {
  assert.equal(run('node', [wrapper, 'bash', '-c', 'kill -KILL $$'], { env }).status, 137);
  assert.equal(run('node', [wrapper, 'no-such-command-here'], { env }).status, 127);
  assert.equal(run('node', [wrapper], { env }).status, 64);
  assert.deepEqual(left(), []);
});
await check('wrapper: a read-only folder is removed and the status is kept', ({ env, left }) => {
  const r = run('node', [wrapper, 'bash', '-c', 'mkdir "$TMPDIR/ro"; touch "$TMPDIR/ro/f"; chmod 555 "$TMPDIR/ro"; exit 3'], { env });
  assert.equal(r.status, 3, r.stderr);
  assert.deepEqual(left(), []);
});
await check('wrapper: no temp folder means the command does not run', ({ box, env }) => {
  const r = run('node', [wrapper, 'touch', path.join(box, 'ran')], { env: { ...env, TMPDIR: path.join(box, 'absent') } });
  assert.equal(r.status, 73);
  assert.equal(existsSync(path.join(box, 'ran')), false);
});
await check('wrapper: the folder name adds at most 11 bytes to a path', ({ tmp, env }) => {
  const r = run('node', [wrapper, 'bash', '-c', 'printf %s "$TMPDIR"'], { env });
  assert.equal(path.dirname(r.stdout), tmp);
  assert.ok(r.stdout.length - tmp.length <= 11, r.stdout);
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  for (const group of [true, false]) {
    await check(`wrapper: ${signal} to ${group ? 'the group' : 'the wrapper alone'} stops everything and leaves nothing`, async ({ box, env, left }) => {
      const test = file(path.join(box, 'halfway.sh'), halfway);
      const end = await stopHalfway('node', [wrapper, 'bash', test], { box, env, signal, group });
      assert.equal(end.by, signal, 'the wrapper must end by the signal, not with a result');
      assert.deepEqual(left(), []);
      assert.equal(alive(Number(readFileSync(path.join(box, 'grandchild'), 'utf8'))), false, 'a process of the test is still running');
    });
  }
}

// ---- the delete refuses anything that is not the folder it made ----
const { removeOwn } = existsSync(wrapper) ? await import(wrapper) : {};
await check('delete: refuses empty, "/", TMPDIR itself, a parent, a neighbour, a link and a plain file', ({ tmp }) => {
  assert.equal(typeof removeOwn, 'function');
  const keep = file(path.join(tmp, 'keep'), 'x');
  const elsewhere = path.join(tmp, 'other');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(tmp, 'ork.LINKED'));
  file(path.join(tmp, 'ork.AFILE1'), 'x');
  mkdirSync(path.join(elsewhere, 'ork.abcdef'));
  // Every row is refused by the name check before any delete, so a wrong answer is a false, not a loss.
  const refused = ['', undefined, '/', '.', '..', tmp, `${tmp}/`, `${tmp}/.`, `${tmp}/ork.abcdef/..`, path.dirname(tmp), keep, elsewhere,
    path.join(tmp, 'ork.LINKED'), path.join(tmp, 'ork.AFILE1'), path.join(elsewhere, 'ork.abcdef'), path.join(tmp, 'ork.absent').slice(0, -1)];
  for (const folder of refused) assert.equal(removeOwn(folder, tmp), false, `accepted ${JSON.stringify(folder)}`);
  for (const parent of ['', undefined, '/']) assert.equal(removeOwn(path.join(tmp, 'ork.abcdef'), parent), false);
  assert.deepEqual(readdirSync(tmp).sort(), ['keep', 'ork.AFILE1', 'ork.LINKED', 'other']);
  mkdirSync(path.join(tmp, 'ork.abcdef'));
  assert.equal(removeOwn(path.join(tmp, 'ork.abcdef'), tmp), true, 'control: its own folder is removed');
  assert.equal(existsSync(path.join(tmp, 'ork.abcdef')), false);
});

// ---- the runner that CI, npm test and every category use ----
await check('runner: a shell and a node test that forget their folders leave nothing, results stay', ({ box, env, left }) => {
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
  await check(`runner: stopped halfway by ${signal} to ${group ? 'the group' : 'the runner alone'}, it leaves nothing and starts no further test`, async ({ box, env, left }) => {
    const suite = path.join(box, 'suite');
    file(path.join(suite, 'test-a.sh'), halfway);
    file(path.join(suite, 'test-b.sh'), 'touch "$BOX/second"\n');
    const end = await stopHalfway('bash', [engine, suite, '--verbose'], { box, env, signal, group });
    assert.equal(end.by, signal, 'a stopped run must not end with a result');
    assert.deepEqual(left(), []);
    assert.equal(existsSync(path.join(box, 'second')), false);
  });
}

await check('full run: stopped halfway by SIGINT, it leaves nothing and starts no further category', async ({ box, env, left }) => {
  const tree = path.join(box, 'tree');
  file(path.join(tree, 'tests/integration/test-a.sh'), halfway);
  file(path.join(tree, 'tests/external/test-b.sh'), 'touch "$BOX/second"\n');
  mkdirSync(path.join(tree, 'scripts/ci'), { recursive: true });
  for (const name of ['tests/run-all-tests.sh', 'scripts/ci/run-tests.sh', 'scripts/ci/in-own-temp.mjs']) {
    if (existsSync(path.join(root, name))) copyFileSync(path.join(root, name), path.join(tree, name));
  }
  const end = await stopHalfway('bash', [path.join(tree, 'tests/run-all-tests.sh'), '--integration'], { box, env, signal: 'SIGINT', group: true });
  assert.equal(end.code, 130);
  assert.deepEqual(left(), []);
  assert.equal(existsSync(path.join(box, 'second')), false);
});

// ---- a test file that is run directly ----
for (const bash of ['bash', ...(existsSync('/bin/bash') ? ['/bin/bash'] : [])]) {
  await check(`direct (${bash}): runs once, same arguments, $0, working folder, stdin and status`, ({ box, env, left }) => {
    file(path.join(box, 'suite/direct.sh'), `${ownTrap}echo run >> "$BOX/runs"; read -r line; printf '|%s' "$line" "$0" "$PWD" "$#" "$@"; exit 9\n`);
    const r = run(bash, ['suite/direct.sh', 'a b', '', '*'], { cwd: box, env, input: 'in\n' });
    assert.equal(r.status, 9, r.stderr);
    assert.equal(r.stdout, `|in|suite/direct.sh|${box}|3|a b||*`);
    assert.equal(readFileSync(path.join(box, 'runs'), 'utf8'), 'run\n');
    assert.deepEqual(left(), []);
  });
}
await check('direct: stopped halfway, it leaves nothing', async ({ box, env, left }) => {
  const test = file(path.join(box, 'halfway.sh'), halfway);
  const end = await stopHalfway('bash', [test], { box, env, signal: 'SIGTERM', group: true });
  assert.equal(end.by, 'SIGTERM');
  assert.deepEqual(left(), []);
});
await check('direct: inside a wrapper there is no second start', ({ box, env, left }) => {
  const test = file(path.join(box, 'inside.sh'), `${ownTrap}[[ "$ORK_OWN_TEMP" == "$TMPDIR" ]]; ls -d "$(dirname "$TMPDIR")"/ork.* | wc -l | tr -d ' '\n`);
  const r = run('node', [wrapper, 'bash', test], { env });
  assert.equal(r.stdout, '1\n', r.stderr);
  assert.deepEqual(left(), []);
});
await check('direct: work done before the helper is loaded is not done twice', ({ box, env, left }) => {
  const test = file(path.join(box, 'late.sh'), `set -euo pipefail\necho work >> "$BOX/runs"\ntrap 'true' EXIT\nsource "$HELPERS"\ntrap 'cleanup_test_env' EXIT\n`);
  assert.equal(run('bash', [test], { env }).status, 0);
  assert.equal(readFileSync(path.join(box, 'runs'), 'utf8'), 'work\n');
  assert.deepEqual(left(), []);
});
await check('direct: loaded by `bash -c` or without the wrapper next to it, the helper still works', ({ box, env, left }) => {
  const c = run('bash', ['-c', 'source "$HELPERS"; echo "$TESTS_RUN"'], { env });
  assert.equal(c.stdout, '0\n', c.stderr);
  mkdirSync(path.join(box, 'copy/tests/fixtures'), { recursive: true });
  copyFileSync(helpers, path.join(box, 'copy/tests/fixtures/test-helpers.sh'));
  const test = file(path.join(box, 'copy/tests/plain.sh'), 'source "$(dirname "$0")/fixtures/test-helpers.sh"; exit 4\n');
  assert.equal(run('bash', [test], { env }).status, 4);
  assert.deepEqual(left(), []);
});

// ---- the two node tests that made a folder per case ----
for (const name of ['tests/skills/functional/test-memory-native.mjs', 'tests/ci/test-skill-autobuild-api-commit.mjs']) {
  await check(`direct: ${path.basename(name)} leaves nothing`, ({ env, left }) => {
    const r = run('node', [path.join(root, name)], { env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(left(), []);
  });
}

// ---- the release gate script, with a stub gh so that it makes all of its files ----
const fixtures = path.join(root, 'tests/ci/fixtures');
const gate = path.join(root, 'scripts/ci/rp-diff-gate-decision.sh');
function gateEnv({ box, env }, before = '') {
  const gh = file(path.join(box, 'bin/gh'), `#!/usr/bin/env bash
${before}case "$2" in
  */files*) name=files ;; */commits*) name=commits ;; */events*) name=events ;; *) name=pr ;;
esac
cat "${fixtures}/rp-diff-gate-$name-5463.json"
`);
  chmodSync(gh, 0o755);
  return {
    ...env, PATH: `${path.join(box, 'bin')}:${env.PATH}`, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '5463', HEAD_REF: ['release-please', 'branches', 'main'].join('--'),
    HEAD_SHA: 'a'.repeat(40), PR_AUTHOR: 'orchestkit-release-bot[bot]',
  };
}
await check('release gate: reads everything through gh, decides skip=true and leaves nothing', (c) => {
  const r = run('bash', [gate], { env: gateEnv(c) });
  assert.equal(r.stdout, 'skip=true\n', r.stderr);
  assert.deepEqual(c.left(), []);
});
await check('release gate: stopped halfway, it leaves nothing', async (c) => {
  const end = await stopHalfway('bash', [gate], { ...c, env: gateEnv(c, 'touch "$BOX/ready"; sleep 60\n'), signal: 'SIGTERM', group: true });
  assert.notEqual(end.code, 0);
  assert.deepEqual(c.left(), []);
});

rmSync(work, { recursive: true, force: true });
console.log(`\n  Passed: ${passed}  Failed: ${failed}`);
process.exit(failed ? 1 : 0);
