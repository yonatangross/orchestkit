// Offline integration test run by ork-lite-install.sh inside Docker only.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

assert.ok(existsSync('/.dockerenv') && existsSync('/fixtures/12.5.0') && existsSync('/built'));
const work = '/tmp/install-test';
const repo = work + '/source';
const url = 'https://example.test/source.git';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
process.env.HOME = work;
process.env.PATH = '/cc:' + process.env.PATH;
process.env.DISABLE_AUTOUPDATER = '1';
mkdirSync(repo + '/.claude-plugin', { recursive: true });
process.chdir(work);
const git = (...args) => execFileSync('git', args, { cwd: repo });
git('init', '-q');
git('config', 'user.name', 'fixture');
git('config', 'user.email', 'fixture@example.test');
git('config', '--global', 'protocol.file.allow', 'always');
git('config', '--global', 'url.file://' + repo + '.insteadOf', url);

const next = '12.6.0'; // Synthetic version in the container only.
function publishFixture(version) {
  const source = version === next ? '/built' : '/fixtures/' + version + '/plugins';
  const { owner, plugins } = json('/fixtures/marketplace.json');
  const names = version === next ? ['ork', 'ork-lite'] : ['ork'];
  const entries = plugins.filter(p => p.name === 'ork');
  if (version === next) {
    const full = entries[0];
    entries.push({ ...full, name: 'ork-lite', source: { ...full.source, path: 'plugins/ork-lite' } });
  }
  assert.equal(entries.length, names.length);
  for (const entry of entries) {
    const dest = repo + '/' + entry.source.path;
    cpSync(source + '/' + entry.name, dest, { recursive: true });
    const file = dest + '/.claude-plugin/plugin.json';
    if (entry.name === 'ork') writeFileSync(file, JSON.stringify({ ...json(file), version }));
    entry.source.url = url;
    entry.source.ref = 'v' + version;
    entry.version = version;
  }
  writeFileSync(repo + '/.claude-plugin/marketplace.json', JSON.stringify({ name: 'orchestkit', owner, plugins: entries }));
  git('add', '-A');
  git('commit', '-qm', version);
  git('tag', 'v' + version);
}

function account(id) {
  process.env.CLAUDE_CONFIG_DIR = work + '/' + id;
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
}
const options = { timeout: 60000, encoding: 'utf8', input: '', maxBuffer: 16777216 };
const plugin = (...args) => execFileSync('claude', ['plugin', ...args], options);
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
function check(version, ...names) {
  // A logged-out CLI still emits init before the authentication error.
  const session = spawnSync('claude', ['-p', 'hi', '--output-format', 'stream-json', '--verbose'], options);
  if (session.error) throw session.error;
  const init = session.stdout.trim().split('\n').map(line => JSON.parse(line)).find(event => event.subtype === 'init');
  assert.ok(init, session.stderr);
  assert.equal(init.slash_commands.filter(cmd => cmd === 'ork:doctor').length, 1);
  const loaded = init.plugins.filter(p => p.name === 'ork');
  assert.deepEqual(loaded.map(p => p.path.split('/').at(-2)).sort(), names.sort());
  for (const { path } of loaded) {
    assert.ok(path.endsWith('/' + version));
    if (path.includes('/ork-lite/')) {
      assert.ok(!existsSync(path + '/hooks'));
      assert.doesNotMatch(readFileSync(path + '/skills/review-pr/SKILL.md', 'utf8'), /^hooks:/m);
    } else {
      const { hooks } = json(path + '/hooks/hooks.json');
      assert.ok(hooks.PreToolUse.some(group => group.hooks.some(h => h.args?.includes('pretool/guards'))));
      assert.ok(existsSync(path + '/hooks/dist/pretool.mjs'));
    }
  }
  console.log('PASS', process.env.CLAUDE_CONFIG_DIR, version, names.join(', '));
}

// Drive the installed CLI through the local model stub. Only a synthetic
// variable is printed if the guard is missing. Generic refusals do not count.
async function denied(order) {
  const log = work + '/' + order + '.jsonl';
  const port = log + '.port';
  const stub = spawn(process.execPath, ['/fixtures/stub-anthropic-api.mjs'], {
    env: {
      ...process.env, STUB_PORT_FILE: port, STUB_LOG: log,
      STUB_TOOL_USE: JSON.stringify({ name: 'Bash', input: { command: 'echo "$ORK_FIXTURE_TOKEN"' } }),
      STUB_GREP: 'This prints the secret variable ORK_FIXTURE_TOKEN',
    },
    stdio: 'inherit',
  });
  try {
    for (let i = 0; i < 100 && !existsSync(port); i++) await new Promise(resolve => setTimeout(resolve, 50));
    const env = {
      ...process.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + readFileSync(port, 'utf8').trim(),
      ANTHROPIC_API_KEY: 'local-stub', ORK_FIXTURE_TOKEN: 'harmless-fixture',
    };
    execFileSync('claude', ['-p', 'run the command', '--allowedTools', 'Bash', '--max-turns', '2'], { ...options, env });
    const hit = readFileSync(log, 'utf8').trim().split('\n').some(line => JSON.parse(line).grep_hit);
    console.log(order, 'ork denial observed:', hit);
    return hit;
  } finally {
    stub.kill();
  }
}

publishFixture('12.3.0');
install('skip', 'ork');
check('12.3.0', 'ork');
publishFixture('12.5.0');
mkdirSync('shared');
for (const id of ['A', 'B']) {
  account(id);
  symlinkSync(work + '/shared', id + '/plugins');
  install(id, 'ork');
  check('12.5.0', 'ork');
}
publishFixture(next);
update('A');
check(next, 'ork');
account('B');
check(next, 'ork');
update('skip');
check(next, 'ork');
install('fresh', 'ork-lite');
check(next, 'ork-lite');
plugin('install', 'ork@orchestkit');
const liteFirst = await denied('lite-first');
check(next, 'ork', 'ork-lite');
account('A');
plugin('install', 'ork-lite@orchestkit');
const fullFirst = await denied('full-first');
check(next, 'ork', 'ork-lite');
plugin('uninstall', 'ork@orchestkit');
check(next, 'ork-lite');
plugin('uninstall', 'ork-lite@orchestkit');
plugin('install', 'ork@orchestkit');
check(next, 'ork');
// A missing denial in either order confirms the README warning about enabling both editions.
assert.deepEqual({ liteFirst, fullFirst }, { liteFirst: true, fullFirst: true }, 'guard missing with both editions enabled');
