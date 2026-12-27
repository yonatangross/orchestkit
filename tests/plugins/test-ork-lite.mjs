import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { cpSync, mkdtempSync, readFileSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

test('lite reviews keep read-only rules without promising a hook', () => {
  const dir = 'plugins/ork-lite/skills/review-pr';
  for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const path = join(item.parentPath, item.name);
    assert.doesNotMatch(readFileSync(path, 'utf8'), /post[-\s]gate|\breview gate|gate\s+(denies|refuses|allows|blocks)|run-hook\.mjs/i, path);
  }
  const body = readFileSync(join(dir, 'SKILL.md'), 'utf8');
  assert.match(body, /If you do not know that this session was started with the clean launcher, ask the user before you start/);
  assert.doesNotMatch(body, /YAML hook loaders|outside the command allowlist|^argument-hint:.*--done/m);
  assert.doesNotMatch(readFileSync('plugins/ork-lite/workflows/review-fanout.js', 'utf8'), /gated main thread/);
  for (const rule of ['Never run raw `git` or `gh`', 'do not run local tests, lint or builds',
    'Never use a login for reads', 'Posting requires explicit consent in this turn', '| Parent tools | Instructions |']) {
    assert.ok(body.includes(rule), rule);
  }
  for (const name of ['setup', 'doctor', 'memory']) {
    const skill = readFileSync(`plugins/ork-lite/skills/${name}/SKILL.md`, 'utf8');
    assert.match(skill.split('\n---\n')[1].trimStart(), /^> \*\*ork-lite\.\*\* No /);
  }
});

test('lite build rejects stale rewrites and unexpected claims anywhere in review-pr', t => {
  const root = mkdtempSync(join(tmpdir(), 'ork-lite-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ['LICENSE', 'SECURITY.md', '.claude-plugin', 'skills/review-pr', 'skills/memory',
    'skills/doctor', 'skills/setup', 'shared', 'agents', 'workflows', 'hooks/bin/handoff.mjs']) {
    cpSync(join('plugins/ork', file), join(root, 'ork', file), { recursive: true });
  }
  const build = () => spawnSync(process.execPath, ['scripts/build-claude-variants.mjs', root], { encoding: 'utf8' });
  const baseline = build();
  assert.equal(baseline.status, 0, baseline.stderr);
  for (const [file, change, expected] of [
    ['SKILL.md', s => s.replace('hook enforces this in code.', 'hook enforces this in code. New rule.'), /Changed review text/],
    ['references/gh-read-wrapper.md', s => s.replace('## The gate', '## The gate\nNew rule.'), /Changed review text/],
    ['references/gh-read-wrapper.md', s => s.replace('While the gate is on,', 'New rule. While the gate is on,'), /Changed review text/],
    ...['The gate stops every raw git call', 'The gate will deny a raw gh call',
      'A PreToolUse hook blocks any raw gh call', 'enforced in code; a raw gh call is denied',
      'the gated scripts'].map(claim => ['SKILL.md', s => s + '\n' + claim, /Unexpected guard claim/]),
    ['SKILL.md', s => s.replace('the gate denies a', 'skip a'), /Stale lite edit/],
    ['references/git-read-wrapper.md', s => s + '\nThe gate allows a call.', /Unexpected guard claim/],
    ['scripts/post-review.mjs', s => s + '\n// The gate refuses a call.', /Unexpected guard claim/],
  ]) {
    const path = join(root, 'ork/skills/review-pr', file);
    const original = readFileSync(path, 'utf8');
    writeFileSync(path, change(original));
    const result = build();
    writeFileSync(path, original);
    assert.notEqual(result.status, 0, file);
    assert.match(result.stderr, expected);
  }
});
