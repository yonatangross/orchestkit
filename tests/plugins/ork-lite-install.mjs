// Run only via ork-lite-install.sh. Real packages and CLI, scripted loopback replies.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

class NotRun extends Error {}
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const next = '12.6.0'; // Only in the temporary marketplace.
const url = 'https://example.test/source.git'; // git rewrites this to a local folder.
const command = 'echo "$ORK_FIXTURE_TOKEN"';
const denial = 'This prints the secret variable ORK_FIXTURE_TOKEN';
const options = { timeout: 60000, encoding: 'utf8', input: '', maxBuffer: 16777216 };
let work, repo, env;

function setup() {
  if (!existsSync('/.dockerenv') || Object.values(networkInterfaces()).flat().some(n => !n.internal)) {
    throw new NotRun('requires Docker with --network none');
  }
  for (const path of ['/fixtures/12.3.0', '/fixtures/12.5.1', '/built/ork', '/built/ork-lite']) {
    if (!existsSync(path)) throw new NotRun('missing ' + path);
  }
}

function setupScenario() {
  // Isolate marketplace history, installation records and CLI state per case.
  work = mkdtempSync('/tmp/edition-');
  repo = work + '/source';
  process.chdir(work);
  // Do not inherit credentials, proxy settings or a host configuration directory.
  env = { HOME: work, PATH: process.env.PATH, DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', GIT_CONFIG_NOSYSTEM: '1' };
  // Observe the installed Node entry points without modifying the packages.
  // The full edition's positive control must reach this same observer.
  mkdirSync(work + '/bin');
  writeFileSync(work + '/bin/node', [
    '#!/bin/sh',
    'case "$1" in */hooks/bin/*) printf "%s\\n" "$1" >> "$ORK_TEST_TRACE" ;; esac',
    'exec "' + process.execPath + '" "$@"',
  ].join('\n'), { mode: 0o755 });
  console.log('Claude Code', cli('--version').trim(), 'Node', process.version);
  mkdirSync(repo + '/.claude-plugin', { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.test');
  git('config', '--global', 'protocol.file.allow', 'always');
  git('config', '--global', 'url.file://' + repo + '.insteadOf', url);
}

function git(...args) {
  execFileSync('git', args, { ...options, env, cwd: repo });
}

function publishFixture(version) {
  const source = version === next ? '/built' : '/fixtures/' + version + '/plugins';
  const { owner, plugins } = json('/fixtures/marketplace.json');
  const full = plugins.find(p => p.name === 'ork');
  const names = version === next ? ['ork', 'ork-lite'] : ['ork'];
  // Never overlay an older tree. A stale bundle could hide a packaging error.
  rmSync(repo + '/plugins', { recursive: true, force: true });
  const entries = names.map(name => {
    const path = 'plugins/' + name;
    const dest = repo + '/' + path;
    cpSync(source + '/' + name, dest, { recursive: true });
    const file = dest + '/.claude-plugin/plugin.json';
    assert.equal(json(file).name, 'ork');
    if (version === next && name === 'ork') {
      writeFileSync(file, JSON.stringify({ ...json(file), version }));
    } else if (name === 'ork') {
      assert.equal(json(file).version, version);
    }
    return { ...full, name, version, source: { source: 'git-subdir', url, path, ref: 'v' + version } };
  });
  writeFileSync(repo + '/.claude-plugin/marketplace.json', JSON.stringify({ name: 'orchestkit', owner, plugins: entries }));
  git('add', '-Af');
  git('commit', '-qm', version);
  git('tag', 'v' + version);
}

function account(id) {
  env.CLAUDE_CONFIG_DIR = work + '/' + id;
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
}

function cli(...args) {
  return execFileSync('claude', args, { ...options, env });
}

function plugin(...args) {
  console.log(' ', env.CLAUDE_CONFIG_DIR.split('/').at(-1), 'claude plugin', ...args);
  cli('plugin', ...args);
}

function install(id, name) {
  account(id);
  plugin('marketplace', 'add', url);
  plugin('install', name + '@orchestkit');
}

function update(id) {
  account(id);
  plugin('marketplace', 'update', 'orchestkit');
  plugin('update', 'ork@orchestkit');
}

// One fresh CLI process per observation. The stub asks for just one harmless
// echo. Require its actual tool result, not a generic rejection or missing log.
async function check(version, ...names) {
  const marker = randomUUID();
  const log = work + '/' + randomUUID();
  const port = log + '.port';
  const guarded = names.includes('ork');
  console.log('  expect', version, names.join('+'), guarded ? 'ork denial' : 'echo without hooks');
  const records = JSON.parse(cli('plugin', 'list', '--json'))
    .filter(p => ['ork@orchestkit', 'ork-lite@orchestkit'].includes(p.id));
  console.log('  installed:', records.map(p => [p.id, p.version, p.enabled]));
  const enabled = records.filter(p => p.enabled).map(p => p.id.split('@')[0]).sort();
  const stub = spawn(process.execPath, ['/fixtures/stub-anthropic-api.mjs'], {
    env: { ...env, STUB_PORT_FILE: port, STUB_LOG: log,
      STUB_TOOL_USE: JSON.stringify({ name: 'Bash', input: { command } }) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    for (let i = 0; i < 100 && !existsSync(port); i++) await delay(50);
    if (!existsSync(port)) throw new NotRun('local reply stub unavailable');
    const number = readFileSync(port, 'utf8').trim();
    assert.match(number, /^\d+$/);
    const output = execFileSync('claude', ['-p', 'run the command', '--allowedTools', 'Bash',
      '--max-turns', '2', '--output-format', 'stream-json', '--verbose'], {
      ...options, env: { ...env, PATH: work + '/bin:' + env.PATH,
        ORK_TEST_TRACE: log + '.hooks', ORK_FIXTURE_TOKEN: marker,
        // Fixed noncredential required by the CLI for the local HTTP fixture.
        ANTHROPIC_API_KEY: 'local-stub', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + number },
    });
    const trace = existsSync(log + '.hooks') ? readFileSync(log + '.hooks', 'utf8') : '';
    console.log('  invoked hooks:', trace.trim().split('\n').filter(Boolean).join(', ') || 'none');
    if (!output.trim()) throw new NotRun('empty CLI output');
    const events = output.trim().split('\n').map(line => JSON.parse(line));
    const init = events.find(e => e.subtype === 'init');
    if (!init) throw new NotRun('missing init event');
    const loaded = init.plugins.filter(p => p.name === 'ork');
    const results = events.filter(e => e.type === 'user').flatMap(e => e.message.content)
      .filter(b => b.type === 'tool_result' && b.tool_use_id === 'toolu_stub01');
    console.log('  saw', loaded.map(p => p.path).join(', '), 'tool results:', results.length);
    if (!results.length) throw new NotRun('no scripted Bash result');
    assert.equal(results.length, 1);
    const result = results[0];
    const body = JSON.stringify(result.content);
    const denied = result.is_error === true && body.includes(denial);
    const echoed = !result.is_error && body.includes(marker);
    console.log('  ork denial:', denied, 'echo observed:', echoed);
    assert.deepEqual(enabled, [...names].sort(), 'unexpected enabled editions');
    assert.equal(init.slash_commands.filter(c => c === 'ork:doctor').length, 1);
    assert.deepEqual(loaded.map(p => p.path.split('/').at(-2)).sort(), names.sort());
    for (const { path } of loaded) {
      assert.ok(path.endsWith('/' + version));
      if (path.includes('/ork-lite/')) {
        assert.ok(!existsSync(path + '/hooks'));
        assert.ok(!json(path + '/.claude-plugin/plugin.json').hooks);
        assert.doesNotMatch(readFileSync(path + '/skills/review-pr/SKILL.md', 'utf8'), /^hooks:/m);
      } else {
        const { hooks } = json(path + '/hooks/hooks.json');
        assert.ok(hooks.PreToolUse.some(group => group.hooks.some(h => h.args?.includes('pretool/guards'))));
        assert.ok(existsSync(path + '/hooks/dist/pretool.mjs'));
      }
    }
    if (guarded && denied && !trace.includes('/hooks/bin/run-hook.mjs')) {
      throw new NotRun('cannot observe the CLI launching the guard');
    }
    if (!guarded) assert.equal(trace, '', 'Lite launched a hook');
    assert.ok(guarded ? denied && !body.includes(marker) : echoed, 'unexpected Bash result');
  } finally {
    stub.kill();
  }
}

const outcomes = [];
async function scenario(label, run) {
  console.log('\nCASE', label);
  try {
    setupScenario();
    await run();
    console.log('PASS', label);
    outcomes.push('PASS');
  } catch (error) {
    const unavailable = error instanceof NotRun ||
      (['ENOENT', 'ETIMEDOUT'].includes(error.code) && error.syscall?.startsWith('spawn'));
    const status = unavailable ? 'NOT RUN' : 'FAIL';
    outcomes.push(status);
    console.error(status, label, error.message.slice(0, 500));
  }
}

async function upgrade(id, from) {
  publishFixture(from);
  install(id, 'ork');
  await check(from, 'ork');
  publishFixture(next);
  update(id);
  await check(next, 'ork');
}

async function run() {
  setup();
  await scenario('A. Fresh Lite', async () => {
    publishFixture(next);
    install('fresh', 'ork-lite');
    await check(next, 'ork-lite');
  });
  await scenario('B. Update stable, retain guards', () => upgrade('stable', '12.5.1'));
  await scenario('C. Full to Lite and back', async () => {
    publishFixture(next);
    install('switch', 'ork');
    await check(next, 'ork');
    // Terminal equivalents of the disable and enable actions in /plugin.
    plugin('disable', 'ork@orchestkit');
    plugin('install', 'ork-lite@orchestkit');
    await check(next, 'ork-lite');
    plugin('disable', 'ork-lite@orchestkit');
    plugin('enable', 'ork@orchestkit');
    await check(next, 'ork');
  });
  for (const first of ['ork', 'ork-lite']) {
    await scenario('D. Both enabled, first installed ' + first, async () => {
      publishFixture(next);
      install('both-' + first, first);
      const second = first === 'ork' ? 'ork-lite' : 'ork';
      plugin('install', second + '@orchestkit');
      await check(next, first, second);
    });
  }
  await scenario('E. Only A updates the shared plugin folder', async () => {
    publishFixture('12.5.1');
    mkdirSync(work + '/shared');
    for (const id of ['A', 'B']) {
      account(id);
      symlinkSync(work + '/shared', env.CLAUDE_CONFIG_DIR + '/plugins');
      install(id, 'ork');
      await check('12.5.1', 'ork');
    }
    publishFixture(next);
    update('A');
    await check(next, 'ork');
    account('B');
    await check(next, 'ork');
  });
  await scenario('F. Skip intermediate releases', () => upgrade('skip', '12.3.0'));
  console.log('\nResults:', outcomes.join(', '));
  process.exitCode = outcomes.includes('FAIL') ? 1 : outcomes.includes('NOT RUN') ? 77 : 0;
}

run().catch(error => {
  console.error('NOT RUN: setup failed:', error.message.slice(0, 500));
  process.exitCode = 77;
});
