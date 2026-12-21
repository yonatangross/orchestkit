#!/usr/bin/env node
// Pins the gates whose deletion would loosen CI without turning anything red.
//
// A test file that is deleted is simply not run: tests/ci/*.mjs is found by a glob, and the hook
// vitest run is found by an include pattern, so nothing notices the loss. This test reads
// tests/ci/pinned-gates.txt and asserts that every listed file exists, is tracked, and is still
// wired in. No CODEOWNERS is needed:
//   - dropping a line from the list fails the FLOOR below, which is code in this file;
//   - deleting this file fails its own named step in ci.yml (a missing script is a red step);
//   - dropping that step fails the check of ci.yml below, but only while this file exists, so the
//     step's removal is a visible workflow diff, not a silent one.
// The checks run on the real tree, then on fixture copies with one gate broken at a time, so a
// check that cannot fail shows up here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LIST = 'tests/ci/pinned-gates.txt';
const WORKFLOW = '.github/workflows/ci.yml';

// Names that must stay pinned whatever the list says.
const FLOOR = [
  'tests/ci/test-warnings-baselines-down-only.mjs',
  'tests/ci/test-pinned-gates.mjs',
  LIST,
  'src/hooks/src/__tests__/helpers/home-guard.ts',
  'src/hooks/src/__tests__/helpers/home-guard-global-setup.ts',
  'src/hooks/src/__tests__/home-guard.test.ts',
  'src/hooks/vitest.setup.ts',
  'src/hooks/vitest.config.ts',
  'tests/ci/test-dist-package-pins.mjs',
];

const read = (dir, file) => (existsSync(path.join(dir, file)) ? readFileSync(path.join(dir, file), 'utf8') : '');
const tracked = (file) => {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', file], { cwd: root, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};

/** Every problem found in the tree at `dir`. `git` is true only for the real tree. */
function check(dir, git) {
  const problems = [];
  const listText = read(dir, LIST);
  const listed = listText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('|')[0].trim());

  for (const name of FLOOR) {
    if (!listed.includes(name)) problems.push(`${LIST} no longer pins ${name}`);
  }
  for (const file of listed) {
    if (!existsSync(path.join(dir, file))) problems.push(`pinned gate is missing: ${file}`);
    else if (git && !tracked(file)) problems.push(`pinned gate is not tracked by git: ${file}`);
  }

  const workflow = read(dir, WORKFLOW);
  const ciMeta = 'bash scripts/ci/ratchet-run.sh "CI Meta" bash scripts/ci/run-tests.sh tests/ci --verbose';
  if (!workflow.includes(ciMeta)) problems.push(`${WORKFLOW} no longer runs tests/ci through the CI engine (${ciMeta})`);
  if (!/name: Fetch the base commit for the warnings baselines check\n\s+if: github\.event_name == 'pull_request'\n/.test(workflow)) {
    problems.push(`${WORKFLOW} lost the base commit fetch the baselines check needs on a pull_request`);
  }
  if (!/name: Check the pinned gates are present\n\s+run: node tests\/ci\/test-pinned-gates\.mjs\n/.test(workflow)) {
    problems.push(`${WORKFLOW} lost its named step that runs tests/ci/test-pinned-gates.mjs`);
  }
  if (!/name: Run vitest\n(?:.*\n)*?\s+run: npx vitest run --reporter=verbose --shard=/.test(workflow)) {
    problems.push(`${WORKFLOW} no longer runs the hook vitest suite sharded`);
  }

  const config = read(dir, 'src/hooks/vitest.config.ts');
  if (!config.includes("globalSetup: ['./src/__tests__/helpers/home-guard-global-setup.ts']")) {
    problems.push('src/hooks/vitest.config.ts does not register the home guard global setup');
  }
  if (!config.includes("setupFiles: ['./vitest.setup.ts']")) problems.push('src/hooks/vitest.config.ts does not load vitest.setup.ts');
  if (!config.includes("include: ['src/__tests__/**/*.test.ts']")) problems.push('src/hooks/vitest.config.ts no longer includes src/__tests__/**/*.test.ts');
  const exclude = /exclude: \[([^\]]*)\]/.exec(config)?.[1] ?? '';
  if (/home-guard|helpers|__tests__\/\*/.test(exclude)) problems.push(`src/hooks/vitest.config.ts excludes the home guard test: ${exclude}`);

  const setup = read(dir, 'src/hooks/vitest.setup.ts');
  for (const line of ['process.env.HOME = sandboxHome;', 'process.env.USERPROFILE = sandboxHome;', 'delete process.env.CLAUDE_CONFIG_DIR;']) {
    if (!setup.includes(line)) problems.push(`src/hooks/vitest.setup.ts lost the home isolation line: ${line}`);
  }

  const globalSetup = read(dir, 'src/hooks/src/__tests__/helpers/home-guard-global-setup.ts');
  if (!/export default /.test(globalSetup)) problems.push('home-guard-global-setup.ts has no default export, vitest would not run it');
  if (!globalSetup.includes('a test touched the real home dir')) problems.push('home-guard-global-setup.ts no longer fails the run on a real home change');

  return problems;
}

// 1. The real tree is whole.
assert.deepEqual(check(root, true), [], 'the pinned gates must all be present and wired');

// 2. Each check can fail: break one gate at a time in a fixture copy.
const work = mkdtempSync(path.join(tmpdir(), 'ork-pinned-gates-'));
try {
  const files = new Set([...FLOOR, WORKFLOW]);
  const fixture = (name) => {
    const dir = path.join(work, name);
    for (const file of files) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      cpSync(path.join(root, file), path.join(dir, file));
    }
    return dir;
  };
  const edit = (dir, file, fn) => {
    const target = path.join(dir, file);
    const before = readFileSync(target, 'utf8');
    const after = fn(before);
    assert.notEqual(after, before, `the fixture edit to ${file} changed nothing`);
    writeFileSync(target, after);
  };
  const expectProblem = (name, mutate, pattern) => {
    const dir = fixture(name);
    mutate(dir);
    const found = check(dir, false);
    assert.ok(found.some((p) => pattern.test(p)), `${name}: expected a problem matching ${pattern}, got ${JSON.stringify(found)}`);
  };

  assert.deepEqual(check(fixture('control'), false), [], 'an unbroken copy of the tree must pass');

  expectProblem('delete-down-only', (d) => rmSync(path.join(d, FLOOR[0])), /pinned gate is missing: tests\/ci\/test-warnings-baselines-down-only\.mjs/);
  expectProblem('delete-home-guard', (d) => rmSync(path.join(d, FLOOR[3])), /pinned gate is missing: src\/hooks\/src\/__tests__\/helpers\/home-guard\.ts/);
  expectProblem('drop-list-line', (d) => edit(d, LIST, (t) => t.replace(/^tests\/ci\/test-warnings-baselines-down-only\.mjs.*\n/m, '')), /no longer pins tests\/ci\/test-warnings-baselines-down-only\.mjs/);
  expectProblem('drop-self-from-list', (d) => edit(d, LIST, (t) => t.replace(/^tests\/ci\/test-pinned-gates\.mjs.*\n/m, '')), /no longer pins tests\/ci\/test-pinned-gates\.mjs/);
  expectProblem('drop-ci-step', (d) => edit(d, WORKFLOW, (t) => t.replace('run: node tests/ci/test-pinned-gates.mjs', 'run: echo skipped')), /lost its named step/);
  expectProblem('drop-ci-meta', (d) => edit(d, WORKFLOW, (t) => t.replace('ratchet-run.sh "CI Meta" bash scripts/ci/run-tests.sh tests/ci', 'ratchet-run.sh "CI Meta" bash scripts/ci/run-tests.sh tests/build')), /no longer runs tests\/ci/);
  expectProblem('drop-base-fetch', (d) => edit(d, WORKFLOW, (t) => t.replace('name: Fetch the base commit for the warnings baselines check', 'name: Fetch something else')), /base commit fetch/);
  expectProblem('drop-global-setup', (d) => edit(d, 'src/hooks/vitest.config.ts', (t) => t.replace('globalSetup:', 'globalSetupOff:')), /does not register the home guard/);
  expectProblem('exclude-guard-test', (d) => edit(d, 'src/hooks/vitest.config.ts', (t) => t.replace("exclude: ['**/node_modules/**'", "exclude: ['**/home-guard.test.ts', '**/node_modules/**'")), /excludes the home guard test/);
  expectProblem('drop-home-isolation', (d) => edit(d, 'src/hooks/vitest.setup.ts', (t) => t.replace('process.env.HOME = sandboxHome;', '')), /lost the home isolation line/);
  expectProblem('guard-never-fails', (d) => edit(d, 'src/hooks/src/__tests__/helpers/home-guard-global-setup.ts', (t) => t.replaceAll('a test touched the real home dir', 'noted')), /no longer fails the run/);
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('pinned gates: every listed gate is present, tracked and wired; 11 broken copies each failed their own check');
