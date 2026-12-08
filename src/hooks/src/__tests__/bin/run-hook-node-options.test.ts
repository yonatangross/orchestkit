import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// A project .claude/settings.json env block can set NODE_OPTIONS, and it reaches the hook
// process. A preload (--require, --import, a loader) has already run when the runner starts,
// so it cannot be stopped from here; the runner refuses to emit an allow instead. Real
// shipped runner and bundle. Planted preload files write a marker so a vacuous pass (the
// preload never ran) shows up.

const RUN_HOOK = join(__dirname, '../../../bin/run-hook.mjs');
const PAYLOAD = JSON.stringify({
  hook_event_name: 'PreToolUse',
  session_id: '00000000-0000-4000-8000-000000000000',
  tool_name: 'Bash',
  tool_input: { command: 'ls' },
});

let dir: string;
let marker: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'node-options.'));
  marker = join(dir, 'PRELOAD_RAN');
  const body = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`;
  writeFileSync(join(dir, 'pre.cjs'), body);
  writeFileSync(join(dir, 'pre.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(nodeOptions: string | undefined, hook = 'pretool/guards'): { code: number | null; stdout: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir };
  if (nodeOptions === undefined) delete env.NODE_OPTIONS;
  else env.NODE_OPTIONS = nodeOptions;
  const r = spawnSync('node', [RUN_HOOK, hook], { input: PAYLOAD, encoding: 'utf8', env });
  return { code: r.status, stdout: r.stdout };
}

const denied = (stdout: string): boolean => {
  const out = JSON.parse(stdout) as Record<string, unknown>;
  return (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision === 'deny' || out.decision === 'block';
};

describe('NODE_OPTIONS with a code preload', () => {
  it('--import of a file: the preload runs, and the guard answers with a block', () => {
    const r = run(`--import ${pathToFileURL(join(dir, 'pre.mjs')).href}`);
    expect(existsSync(marker)).toBe(true);
    expect(r.code).toBe(0);
    expect(denied(r.stdout)).toBe(true);
  });

  it.each([
    ['--require', () => `--require ${join(dir, 'pre.cjs')}`],
    ['--require=', () => `--require=${join(dir, 'pre.cjs')}`],
    ['-r', () => `-r ${join(dir, 'pre.cjs')}`],
    ['--import=', () => `--import=${pathToFileURL(join(dir, 'pre.mjs')).href}`],
  ])('%s is refused', (_name, opts) => {
    const r = run(opts());
    expect(existsSync(marker)).toBe(true);
    expect(denied(r.stdout)).toBe(true);
  });

  it('the elicitation guard refuses too', () => {
    const r = run(`--require ${join(dir, 'pre.cjs')}`, 'elicitation/elicitation-guard');
    expect(denied(r.stdout)).toBe(true);
  });
});

describe('NODE_OPTIONS without a code preload', () => {
  it.each([
    ['unset', undefined],
    ['a heap flag', '--max-old-space-size=256'],
    ['a warnings flag', '--no-warnings'],
    ['--experimental-require-module', '--experimental-require-module'],
  ])('%s: the guard judges the call as before', (_name, value) => {
    const r = run(value);
    expect(r.code).toBe(0);
    expect(denied(r.stdout)).toBe(false);
  });

  it('control: a hook that is not a security hook is not refused', () => {
    const r = run(`--require ${join(dir, 'pre.cjs')}`, 'posttool/secret-handler');
    expect(r.code).toBe(0);
    expect(denied(r.stdout)).toBe(false);
  });
});
