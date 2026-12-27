import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const plugin = name => json(`plugins/${name}/.claude-plugin/plugin.json`);
const full = plugin('ork');
const lite = plugin('ork-lite');
test('lite gets its version only from the marketplace', () => {
  assert.equal(lite.name, 'ork');
  assert.ok(!('version' in lite));
  assert.ok(!existsSync('plugins/ork-lite/plugin.json'));
  assert.ok(!existsSync('plugins/ork-lite/.cursor-plugin'));
  const { plugins } = json('.claude-plugin/marketplace.json');
  assert.equal(plugins[1].name, 'ork-alpha');
  const entry = plugins.find(p => p.name === 'ork-lite');
  if (entry) {
    assert.equal(entry.source.path, 'plugins/ork-lite');
    assert.equal(entry.source.ref, 'v' + entry.version);
    assert.equal(entry.source.ref, plugins[0].source.ref);
  }
});

test('lite has the full skill, agent and workflow inventory without hook registrations', () => {
  assert.equal(lite.skills, full.skills);
  assert.equal(lite.workflows, full.workflows);
  for (const key of ['userConfig', 'hooks', 'dependencies']) assert.ok(!(key in lite));
  assert.ok(!existsSync('plugins/ork-lite/hooks'));
  for (const dir of ['skills', 'agents', 'workflows']) {
    // Earlier tests can import Python helpers in just one of the packages.
    const files = root => readdirSync(join(root, dir), { recursive: true })
      .filter(file => !file.split(/[\\/]/).includes('__pycache__')).sort();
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

test('ork retains all three blocking registrations', () => {
  const registry = json('plugins/ork/hooks/hooks.json');
  assert.deepEqual(registry, json('src/hooks/hooks.json'));
  for (const event of ['PreToolUse', 'PreSkillShellCommand', 'Elicitation']) {
    assert.equal(registry.hooks[event][0].hooks[0].onFailure, 'block');
  }
});

test('manual lite handoff can load its helper without registering hooks', () => {
  const script = 'plugins/ork-lite/skills/memory/scripts/handoff.mjs';
  const output = execFileSync(process.execPath, [script], { encoding: 'utf8' });
  assert.match(output, /Usage: handoff.mjs resume/);
});
