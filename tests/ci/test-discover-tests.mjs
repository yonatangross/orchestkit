#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const discover = path.join(root, 'scripts/ci/discover-tests.sh');
const workflow = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
// CI selects the skill, agent and subagent rosters through explicit steps of the required
// "Agents & Skills" job, each wrapped in scripts/ci/ratchet-run.sh with its category label. Since
// test diet wave 2 removed the full run from that job (each job holds its own category to its own
// warnings line), these steps are the only CI path for the three suites, so the steps are pinned
// here, exact lines and not a truthy match. The full runner (tests/run-all-tests.sh, the local
// `npm test`) must keep running the same three suites through the same CI engine.
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CI_ENGINE = 'scripts/ci/run-tests.sh';
const SKILLS_DIR = 'tests/skills';
for (const [label, dir] of [['Skills', 'skills'], ['Agents', 'agents'], ['Subagents', 'subagents']]) {
  const step = new RegExp(`^\\s+bash scripts/ci/ratchet-run\\.sh ${label} bash ${escapeRegExp(CI_ENGINE)} tests/${dir} --verbose$`, 'm');
  assert.match(workflow, step, `ci.yml must run tests/${dir} as a ratchet-wrapped step`);
}
assert.doesNotMatch(workflow, /^\s+bash tests\/run-all-tests\.sh\b/m, 'ci.yml no longer runs the full suite (wave 2)');
const runAll = readFileSync(path.join(root, 'tests/run-all-tests.sh'), 'utf8');
assert.match(runAll, /^RUNNER="\$PROJECT_ROOT\/scripts\/ci\/run-tests\.sh"$/m, 'full run must use the CI engine');
assert.match(runAll, /bash "\$RUNNER" "\$SCRIPT_DIR\/\$dir" --verbose/, 'run_dir must call the engine with --verbose');
for (const [label, dir] of [['Skills', 'skills'], ['Agents', 'agents'], ['Subagents', 'subagents']]) {
  assert.match(runAll, new RegExp(`^\\s+run_dir "${label}" "${dir}"$`, 'm'), `full run must execute tests/${dir}`);
}
const work = mkdtempSync(path.join(tmpdir(), 'ork-discover-tests.'));
const run = (script, args, cwd = root) => spawnSync('bash', [script, ...args], { cwd, encoding: 'utf8' });
const strip = text => text.replace(/\x1b\[[0-9;]*m/g, '');
try {
  // Mirror names, not bodies: the CI runner selects the roster without running real tests.
  const mirror = dir => {
    mkdirSync(path.join(work, dir), { recursive: true });
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) mirror(name);
      else if (entry.isFile()) writeFileSync(path.join(work, name), entry.name.endsWith('.sh') ? 'exit 0\n' : '');
    }
  };
  mirror(SKILLS_DIR);
  const selected = run(path.join(root, CI_ENGINE), [SKILLS_DIR, '--verbose'], work);
  assert.equal(selected.status, 0, selected.stdout + selected.stderr);
  const expected = [...strip(selected.stdout).matchAll(/^\[RUN\] (.+)$/gm)].map(m => m[1]).sort();
  assert.ok(expected.length > 0, 'CI must select skill tests');
  const listed = run(discover, [SKILLS_DIR]);
  assert.equal(listed.status, 0, listed.stderr);
  const actual = listed.stdout.split('\n').filter(line => line.startsWith(`${SKILLS_DIR}/`)).sort();
  const missing = expected.filter(file => !actual.includes(file));
  assert.equal(missing.length, 0, `missing ${missing.length} CI skill tests:\n${missing.join('\n')}`);
  assert.deepEqual(actual, expected);
  assert.equal(run(discover, [SKILLS_DIR, '--count']).stdout.trim(), String(expected.length));
  const categories = run(discover, [SKILLS_DIR, '--by-category']);
  assert.equal(categories.status, 0, categories.stderr);
  for (const file of expected) assert.ok(categories.stdout.includes(`  - ${path.basename(file)}\n`));
  const shellOnly = run(discover, [SKILLS_DIR, '--pattern', 'test-*.sh', '--count']);
  // The runner treats its default shell pattern as the combined default too.
  assert.equal(shellOnly.stdout.trim(), String(expected.length));
  const nodeOnly = run(discover, [SKILLS_DIR, '--pattern', 'test-*.mjs', '--count']);
  assert.equal(nodeOnly.stdout.trim(), String(expected.filter(file => file.endsWith('.mjs')).length));
  mkdirSync(path.join(work, 'empty'));
  assert.equal(run(discover, [path.join(work, 'empty'), '--count']).stdout.trim(), '0');
  assert.equal(run(discover, [path.join(work, 'empty')]).status, 0);
  assert.equal(run(discover, [path.join(work, 'empty'), '--by-category']).status, 0);
  const absent = run(discover, [path.join(work, 'missing')]);
  assert.notEqual(absent.status, 0);
  assert.match(absent.stdout, /Directory not found:/);
  console.log(`PASS: discovery matches all ${expected.length} CI skill tests (${expected.filter(file => file.endsWith('.mjs')).length} node tests)`);
  console.log('PASS: count, categories, patterns, empty and missing directories');
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
