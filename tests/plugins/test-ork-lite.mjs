import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const plugin = name => json(`plugins/${name}/.claude-plugin/plugin.json`);
const full = plugin('ork');
const lite = plugin('ork-lite');
const addon = plugin('ork-guards');
const registry = json('plugins/ork/hooks/hooks.json');
const variants = ['ork', 'ork-lite', 'ork-guards'];

test('stable names, source paths and pins agree, alpha stays at index one', () => {
  const { plugins } = json('.claude-plugin/marketplace.json');
  assert.equal(plugins[1].name, 'ork-alpha');
  assert.equal(plugins[1].source.ref, 'main');
  for (const name of variants) {
    const entries = plugins.filter(p => p.name === name);
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.deepEqual(entry.source, { ...plugins[0].source, path: 'plugins/' + name });
    assert.equal(entry.source.ref, 'v' + entry.version);
    assert.equal(plugin(name).version, full.version);
    assert.equal(plugin(name).name, name === 'ork-lite' ? 'ork' : name);
  }
});

test('lite has the full skill, agent and workflow inventory without hook registrations', () => {
  assert.equal(lite.skills, full.skills);
  assert.equal(lite.workflows, full.workflows);
  for (const key of ['userConfig', 'hooks', 'dependencies']) assert.ok(!(key in lite));
  assert.ok(!existsSync('plugins/ork-lite/hooks'));
  for (const dir of ['skills', 'agents', 'workflows']) {
    const files = root => readdirSync(join(root, dir), { recursive: true }).sort();
    assert.deepEqual(files('plugins/ork-lite'), files('plugins/ork'));
    for (const file of files('plugins/ork-lite')) {
      if (!(file.endsWith('SKILL.md') || (dir === 'agents' && file.endsWith('.md')))) continue;
      const body = readFileSync(join('plugins/ork-lite', dir, file), 'utf8');
      assert.doesNotMatch(body.split('\n---\n')[0], /^hooks:/m, file);
    }
  }
  const review = root => readFileSync(root + '/skills/review-pr/SKILL.md', 'utf8');
  assert.match(review('plugins/ork'), /skill\/review-post-gate"\s+onFailure: block/);
  assert.doesNotMatch(review('plugins/ork-lite'), /The review gate is on|hooks\/bin\/run-hook/);
});

test('full registry stays intact and the add-on uses identical global checks and bundles', () => {
  assert.deepEqual(registry, json('src/hooks/hooks.json'));
  assert.deepEqual(addon.userConfig, full.userConfig);
  assert.ok(!existsSync('plugins/ork-guards/skills'));
  const events = ['PreToolUse', 'PreSkillShellCommand', 'Elicitation', 'PostToolUse'];
  const { hooks } = json('plugins/ork-guards/hooks/hooks.json');
  assert.deepEqual(Object.keys(hooks).sort(), events.sort());
  for (const key of events) {
    assert.deepEqual(hooks[key], registry.hooks[key]);
    if (key !== 'PostToolUse') assert.equal(hooks[key][0].hooks[0].onFailure, 'block');
  }
  for (const file of ['bin/run-hook.mjs', 'dist/pretool.mjs', 'dist/posttool.mjs', 'dist/skill.mjs']) {
    assert.deepEqual(readFileSync('plugins/ork-guards/hooks/' + file), readFileSync('plugins/ork/hooks/' + file));
  }
});

test('manual lite handoff can load its helper without registering hooks', () => {
  const script = 'plugins/ork-lite/skills/memory/scripts/handoff.mjs';
  const output = execFileSync(process.execPath, [script], { encoding: 'utf8' });
  assert.match(output, /Usage: handoff.mjs resume/);
});
