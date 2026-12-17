import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// bin/run-hook.mjs loads bin/normalize-input.mjs (#5859). With a static import, a missing or broken
// file would exit 1 before the runner's first line, and Claude Code lets the call through on exit 1.
// These probes run the real runner from a scratch copy of bin/ with that file damaged.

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

const DAMAGE: [string, () => void][] = [
  ['missing', () => rmSync(join(bin, 'normalize-input.mjs'))],
  ['a syntax error', () => writeFileSync(join(bin, 'normalize-input.mjs'), 'export function normalizeInput( {\n')],
  ['throwing on load', () => writeFileSync(join(bin, 'normalize-input.mjs'), 'throw new Error("boom");\n')],
  ['throwing a value that cannot be printed', () => writeFileSync(join(bin, 'normalize-input.mjs'), 'throw Object.create(null);\n')],
  ['empty', () => writeFileSync(join(bin, 'normalize-input.mjs'), '')],
  ['without its project-dir.mjs', () => rmSync(join(bin, 'project-dir.mjs'))],
];

describe('control: an undamaged copy of the runner', () => {
  it.each([...SECURITY, 'posttool/secret-handler'])('%s runs its handler', (hook) => {
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ continue: true, suppressOutput: true });
  });
});

describe.each(DAMAGE)('normalize-input.mjs is %s', (_name, damage) => {
  it.each(SECURITY)('%s blocks (exit 2, nothing on stdout)', (hook) => {
    damage();
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('normalize-input.mjs');
  });

  it('a hook that is not a security hook ends like one with a broken bundle', () => {
    damage();
    const r = run('posttool/secret-handler');
    const row = JSON.parse(readFileSync(join(root, '.claude', 'analytics', 'hook-timing.jsonl'), 'utf8').trim()) as Record<string, unknown>;
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('normalize-input.mjs');
    expect(row).toMatchObject({ hook: 'posttool/secret-handler', ok: false, verdict: 'bundle-error' });
  });
});

describe('the review gate keeps its exit guidance', () => {
  it('names /ork:review-pr --done when the module is missing', () => {
    rmSync(join(bin, 'normalize-input.mjs'));
    expect(existsSync(join(bin, 'normalize-input.mjs'))).toBe(false);
    expect(run('skill/review-post-gate').stderr.trimEnd().endsWith('Type /ork:review-pr --done to release it, or /clear.')).toBe(true);
  });
});

describe('a bundle that throws a value that cannot be printed', () => {
  it.each([['pretool/guards', 'pretool', 2], ['skill/review-post-gate', 'skill', 2], ['posttool/secret-handler', 'posttool', 1]] as const)('%s', (hook, bundle, code) => {
    writeFileSync(join(root, 'hooks', 'dist', `${bundle}.mjs`), 'throw Object.create(null);\n');
    const r = run(hook);
    expect(r.code).toBe(code);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('unreadable error');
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

describe('a module whose normalizeInput returns nothing', () => {
  it.each(SECURITY)('%s blocks', (hook) => {
    writeFileSync(join(bin, 'normalize-input.mjs'), 'export function normalizeInput() {}\n');
    const r = run(hook);
    expect(r.stderr).toContain(`BLOCKED: security hook "${hook}"`);
    expect(r.stdout).toMatch(/"permissionDecision":"deny"|"decision":"block"/);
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
