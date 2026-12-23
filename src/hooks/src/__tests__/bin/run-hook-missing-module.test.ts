import { expectGuardNotice } from './expect-guard-notice.js';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// bin/run-hook.mjs loads four modules of its own (#5859, #5862). With a static import, a missing or
// broken file would exit 1 before the runner's first line, and Claude Code lets the call through on
// any exit code but 2. These probes run the real runner from a scratch copy of bin/ with a file damaged.

const BIN = join(__dirname, '../../../bin');
const SECURITY = ['pretool/guards', 'skill/review-post-gate', 'elicitation/elicitation-guard'];
const PAYLOAD = JSON.stringify({
  hook_event_name: 'PreToolUse',
  session_id: '00000000-0000-4000-8000-000000000000',
  tool_name: 'Bash',
  tool_input: { command: 'ls' },
});

let root: string;
let bin: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'missing-module.'));
  bin = join(root, 'hooks', 'bin');
  mkdirSync(bin, { recursive: true });
  for (const f of readdirSync(BIN).filter((name) => name.endsWith('.mjs'))) copyFileSync(join(BIN, f), join(bin, f));
  const dist = join(root, 'hooks', 'dist');
  mkdirSync(dist);
  const allow = '() => ({ continue: true, suppressOutput: true })';
  for (const [bundle, hooks] of Object.entries({
    pretool: ['pretool/guards', 'elicitation/elicitation-guard'],
    skill: ['skill/review-post-gate'],
    posttool: ['posttool/secret-handler'],
  })) {
    writeFileSync(join(dist, `${bundle}.mjs`), `export const hooks = { ${hooks.map((h) => `'${h}': ${allow}`).join(', ')} };\n`);
  }
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(hook: string): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync('node', [join(bin, 'run-hook.mjs'), hook], {
    input: PAYLOAD,
    encoding: 'utf8',
    env: { ...process.env, HOME: root, CLAUDE_PROJECT_DIR: root, NODE_OPTIONS: '' },
    timeout: 15000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const damageFile = (file: string, text: string | null): void => {
  if (text === null) rmSync(join(bin, file));
  else writeFileSync(join(bin, file), text);
};

/** Each way a file can be damaged: its new text, or null for a missing file. */
const DAMAGE: [string, string | null][] = [
  ['missing', null],
  ['a syntax error', 'export function broken( {\n'],
  ['empty', ''],
  ['throwing on load', 'throw new Error("boom");\n'],
  ['throwing a value that cannot be printed', 'throw Object.create(null);\n'],
  ['throwing null', 'throw null;\n'],
];

/** The modules no hook can run without. The second column is the file to damage, the first the one named on stderr. */
const REQUIRED: [string, string][] = [
  ['bundle-map.mjs', 'bundle-map.mjs'],
  ['output-guard.mjs', 'output-guard.mjs'],
  ['output-guard.mjs', 'cc-output-keys.generated.mjs'],
  ['normalize-input.mjs', 'normalize-input.mjs'],
  ['normalize-input.mjs', 'project-dir.mjs'],
];

const timingRows = (): Record<string, unknown>[] =>
  readFileSync(join(root, '.claude', 'analytics', 'hook-timing.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

const NEVER_SETTLES = 'await new Promise(() => {});\n';

describe('control: an undamaged copy of the runner', () => {
  it.each([...SECURITY, 'posttool/secret-handler'])('%s runs its handler', (hook) => {
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ continue: true, suppressOutput: true });
  });
});

describe.each(REQUIRED)('%s cannot load because %s is damaged', (named, file) => {
  describe.each(DAMAGE)('%s', (_name, text) => {
    it.each(SECURITY)('%s returns only a notice', (hook) => {
      damageFile(file, text);
      const r = run(hook);
      expectGuardNotice(r);
      expect(r.stderr).toContain(named);
    });

    it('a hook that is not a security hook ends like one with a broken bundle', () => {
      damageFile(file, text);
      const r = run('posttool/secret-handler');
      expectGuardNotice(r, 'output');
      expect(r.stderr).toContain(named);
      expect(timingRows()).toEqual([expect.objectContaining({ hook: 'posttool/secret-handler', ok: false, verdict: 'bundle-error' })]);
    });
  });
});

describe.each(DAMAGE)('analytics-rotate.mjs is damaged: %s', (_name, text) => {
  it.each([...SECURITY, 'posttool/secret-handler'])('%s still runs and is still timed, only rotation is lost', (hook) => {
    damageFile('analytics-rotate.mjs', text);
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ continue: true, suppressOutput: true });
    expect(r.stderr).toContain('analytics logs are not rotated');
    expect(timingRows()).toEqual([expect.objectContaining({ hook, ok: true })]);
  });
});

describe('two modules damaged at once', () => {
  it('reports the failure and still writes the timing row', () => {
    damageFile('analytics-rotate.mjs', null);
    damageFile('bundle-map.mjs', null);
    expectGuardNotice(run('pretool/guards'));
    expect(timingRows()).toEqual([expect.objectContaining({ verdict: 'bundle-error' })]);
  });
});

// Node exits 13 when a top-level await never settles, and 0 when a handler never settles.
describe('something that never settles', () => {
  it.each(['analytics-rotate.mjs', 'bundle-map.mjs', 'output-guard.mjs', 'normalize-input.mjs', '../dist/pretool.mjs'])('%s: a security hook reports an incomplete run on exit', (file) => {
    damageFile(file, NEVER_SETTLES);
    const r = run('pretool/guards');
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Guard did not run. The runner ended without an answer');
    if (!file.startsWith('..')) expect(run('posttool/secret-handler').code).toBe(13);
  });

  it('the review gate names its way out', () => {
    damageFile('bundle-map.mjs', NEVER_SETTLES);
    const r = run('skill/review-post-gate');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Guard did not run');
  });

  it('a security handler that never settles warns', () => {
    writeFileSync(join(root, 'hooks', 'dist', 'pretool.mjs'), "export const hooks = { 'pretool/guards': () => new Promise(() => {}) };\n");
    const r = run('pretool/guards');
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
  });
});

// The exit code follows the printed answer, not the other way round (review of #5864).
describe('the exit code of a security hook follows its answer', () => {
  it.each(['bundle-map.mjs', 'output-guard.mjs', 'normalize-input.mjs', 'analytics-rotate.mjs', '../dist/pretool.mjs'])('%s calls process.exit(0) while it loads: warning', (file) => {
    damageFile(file, 'process.exit(0);\n');
    const r = run('pretool/guards');
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('ended without an answer');
  });

  it.each([
    ['allows', '{ continue: true, suppressOutput: true }'],
    ['denies', "{ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } }"],
  ])('a handler that %s and fails after the answer keeps its answer and exit 0', (_name, result) => {
    writeFileSync(
      join(root, 'hooks', 'dist', 'pretool.mjs'),
      `export const hooks = { 'pretool/guards': () => { setTimeout(() => { throw new Error('late'); }, 50); return ${result}; } };\n`,
    );
    const r = run('pretool/guards');
    expect(r.code).toBe(0);
    expect(r.stdout.includes('"permissionDecision":"deny"')).toBe(_name === 'denies');
    expect(JSON.parse(r.stdout)).toMatchObject({ continue: true });
    expect(r.stderr).toContain('late');
    expect(r.stderr).not.toContain('ended without an answer');
  });

  it('a handler that fails before it answers exits unsuccessfully', () => {
    writeFileSync(
      join(root, 'hooks', 'dist', 'pretool.mjs'),
      "export const hooks = { 'pretool/guards': () => new Promise(() => { setTimeout(() => { throw new Error('early'); }, 10); }) };\n",
    );
    const r = run('pretool/guards');
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
  });
});

describe('the review gate keeps its exit guidance', () => {
  it('warns when the module is missing', () => {
    rmSync(join(bin, 'normalize-input.mjs'));
    expect(existsSync(join(bin, 'normalize-input.mjs'))).toBe(false);
    expect(run('skill/review-post-gate').stderr.includes('Guard did not run')).toBe(true);
  });
});

describe('a bundle that throws a value that cannot be printed', () => {
  it.each([['pretool/guards', 'pretool'], ['skill/review-post-gate', 'skill'], ['posttool/secret-handler', 'posttool']] as const)('%s', (hook, bundle) => {
    writeFileSync(join(root, 'hooks', 'dist', `${bundle}.mjs`), 'throw Object.create(null);\n');
    const r = run(hook);
    expectGuardNotice(r, hook === 'posttool/secret-handler' ? 'output' : 'call');
    expect(r.stderr).toContain('unreadable error');
  });
});

// The load failed, whatever was thrown: `throw null` used to look like a bundle that is not built yet.
describe.each(['null', 'undefined', '0', "''", 'false'])('a bundle that throws %s', (thrown) => {
  it.each([['pretool/guards', 'pretool'], ['posttool/secret-handler', 'posttool']] as const)('%s', (hook, bundle) => {
    writeFileSync(join(root, 'hooks', 'dist', `${bundle}.mjs`), `throw ${thrown};\n`);
    const r = run(hook);
    expectGuardNotice(r, hook === 'posttool/secret-handler' ? 'output' : 'call');
    expect(r.stderr).toContain(`${bundle}.mjs exists but failed to load`);
  });
});

describe('timing', () => {
  it('counts the module load as load time, not as stdin time', () => {
    const file = join(bin, 'normalize-input.mjs');
    writeFileSync(file, `await new Promise((done) => setTimeout(done, 400));\n${readFileSync(file, 'utf8')}`);
    expect(run('pretool/guards').code).toBe(0);
    const row = JSON.parse(readFileSync(join(root, '.claude', 'analytics', 'hook-timing.jsonl'), 'utf8').trim().split('\n')[0]) as Record<string, number>;
    expect(row.t_bundle_ms).toBeGreaterThanOrEqual(390);
    expect(row.t_stdin_ms).toBeLessThan(390);
  });
});

describe.each([
  ['nothing', 'export function normalizeInput() {}\n'],
  ['an object without the marker', 'export function normalizeInput() { return {}; }\n'],
  ['a marker that is not a boolean', 'export function normalizeInput() { return { __orkEmptyPayload: "no" }; }\n'],
  ['a Promise', 'export async function normalizeInput(input) { input.__orkEmptyPayload = false; return input; }\n'],
])('a module whose normalizeInput returns %s', (_name, text) => {
  it.each([...SECURITY, 'posttool/secret-handler'])('%s emits a notice', (hook) => {
    writeFileSync(join(bin, 'normalize-input.mjs'), text);
    const r = run(hook);
    expectGuardNotice(r, hook === 'posttool/secret-handler' ? 'output' : 'call');
    expect(r.stderr).toContain('normalizeInput returned no normalized payload');
  });
});

describe('what the runner passes to the module', () => {
  it('gives the handler its own plugin root', () => {
    writeFileSync(
      join(root, 'hooks', 'dist', 'pretool.mjs'),
      "export const hooks = { 'pretool/guards': (input) => ({ continue: true, systemMessage: `root=${input.plugin_root}` }) };\n",
    );
    const message = (JSON.parse(run('pretool/guards').stdout) as { systemMessage: string }).systemMessage;
    expect(message).toBe(`root=${realpathSync(root)}`);
  });
});

describe('a plugin without its bundles, next to an older cached version that has them', () => {
  it.each([...SECURITY, 'posttool/secret-handler'])('%s does not run the older bundle', (hook) => {
    const cache = join(root, 'cache');
    for (const version of ['1.0.0', '2.0.0']) cpSync(join(root, 'hooks'), join(cache, version, 'hooks'), { recursive: true });
    rmSync(join(cache, '2.0.0', 'hooks', 'dist'), { recursive: true });
    bin = join(cache, '2.0.0', 'hooks', 'bin');
    const r = run(hook);
    expectGuardNotice(r, hook === 'posttool/secret-handler' ? 'output' : 'call');
    expect(r.stderr).toContain('different plugin version');
  });
});
