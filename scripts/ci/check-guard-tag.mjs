// Inspect the tag as data. The pin job has write access, so it must never
// import tagged code. CI separately runs the real handler exports on build.
import { execFileSync } from 'node:child_process';
import { bundleCandidates } from '../../src/hooks/bin/bundle-map.mjs';

const tag = process.argv[2];
const files = new Map();
function read(file) {
  if (files.has(file)) return files.get(file);
  const path = 'plugins/ork-guards/hooks/' + file;
  const data = execFileSync('git', ['cat-file', 'blob', tag + ':' + path], { encoding: 'utf8' });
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
try {
  checkTag();
} catch (err) {
  console.error('bump-stable-pin: incomplete guard package: ' + err.message.split('\n')[0]);
  process.exitCode = 1;
}
