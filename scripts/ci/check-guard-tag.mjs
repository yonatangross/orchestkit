// Inspect the tag as data. The pin job has write access, so it must never
// import tagged code. CI separately runs the real handler exports on build.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { BUILD_ID_RE, bundleCandidates } from '../../src/hooks/bin/bundle-map.mjs';

const tag = process.argv[2];
const version = tag.replace(/^refs\/tags\/v/, '');
const files = new Map();
const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
const blob = (path) => git('cat-file', 'blob', tag + ':' + path);

// What run-hook.mjs reads from each bundle, next to the handlers.
const EXPORTS = {
  pretool: ['hooks', 'buildContext', 'commandGuardIds', 'WALK_TIMEOUT_REASON'],
  posttool: ['hooks', 'buildContext', 'supportsMcpKeepSecretResults'],
  skill: ['hooks', 'buildContext', 'scopedReview'],
};
function read(file) {
  if (files.has(file)) return files.get(file);
  const path = 'plugins/ork-guards/hooks/' + file;
  const data = blob(path).toString('utf8');
  if (!data.trim()) throw new Error('empty ' + path);
  files.set(file, data);
  return data;
}

// Follow the runner's literal module loads and their local imports.
function checkModule(name) {
  const file = 'bin/' + name;
  if (files.has(file)) return;
  const code = read(file);
  for (const [, dependency] of code.matchAll(/(?:loadRunnerModule\(['"]|(?:from\s+|import\(\s*)['"]\.\/)([\w.-]+\.mjs)['"]/g)) {
    checkModule(dependency);
  }
}

function checkTag() {
  checkModule('run-hook.mjs');
  const { hooks } = JSON.parse(read('hooks.json'));
  const handlers = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks));
  if (!handlers.length) throw new Error('no registered hooks');
  for (const { args } of handlers) {
    const [runner, id] = args;
    if (runner !== '${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs' || !id) throw new Error('invalid runner registration');
    const [bundle] = bundleCandidates(id);
    if (!bundle) throw new Error('no bundle for ' + id);
    const code = read('dist/' + bundle + '.mjs');
    // esbuild emits the entry map unminified. Fail closed on format changes.
    const map = /^var hooks = \{([^}]+)\};/m.exec(code)?.[1] ?? '';
    const entries = new Map(Array.from(map.matchAll(/^\s*"([^"]+)":\s*(\w+),?$/gm), m => [m[1], m[2]]));
    const fn = entries.get(id);
    if (!fn || !code.includes('function ' + fn + '(') || !/^export \{[^}]*\bhooks\b[^}]*\}/m.test(code)) {
      throw new Error('no handler for ' + id + ' in ' + bundle + '.mjs');
    }
  }
}
// The parts of one release must come from one build. Nothing here can tell a
// bundle that was faked on purpose: bump-stable-pin.sh takes only tags on main.
function checkOneRelease() {
  const ids = new Set();
  for (const [bundle, names] of Object.entries(EXPORTS)) {
    const code = read('dist/' + bundle + '.mjs');
    ids.add(BUILD_ID_RE.exec(code.split('\n', 2)[1])?.[1] ?? '');
    const exported = /^export \{([^}]*)\}/m.exec(code)?.[1].split(',').map(name => name.trim()) ?? [];
    for (const name of names) {
      if (!exported.includes(name)) throw new Error(bundle + '.mjs does not export ' + name);
    }
  }
  if (ids.size !== 1 || ids.has('')) throw new Error('the bundles come from different builds');
  if (!blob('src/hooks/hooks.json').equals(blob('plugins/ork-guards/hooks/hooks.json'))) {
    throw new Error('hooks.json differs from src/hooks/hooks.json');
  }
  for (const name of ['ork', 'ork-guards']) {
    const manifest = JSON.parse(blob('plugins/' + name + '/.claude-plugin/plugin.json').toString('utf8'));
    if (manifest.name !== name || manifest.version !== version) throw new Error(name + ' is not version ' + version);
    if (name === 'ork-guards' && !Object.keys(manifest.userConfig ?? {}).length) throw new Error('ork-guards has no options');
  }
  const dir = 'plugins/ork/skills/review-pr/scripts/';
  const scripts = git('ls-tree', '--name-only', tag, dir).toString('utf8').split('\n').filter(Boolean);
  const pins = JSON.parse(read('review-scripts.json'));
  const actual = Object.fromEntries(scripts.map(path => [path.slice(dir.length), createHash('sha256').update(blob(path)).digest('hex')]));
  if (!scripts.length || JSON.stringify(Object.entries(pins).sort()) !== JSON.stringify(Object.entries(actual).sort())) {
    throw new Error('review-scripts.json does not match plugins/ork');
  }
}

try {
  checkTag();
  checkOneRelease();
} catch (err) {
  console.error('bump-stable-pin: incomplete guard package: ' + err.message.split('\n')[0]);
  process.exitCode = 1;
}
