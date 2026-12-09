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

  // Node splits NODE_OPTIONS on spaces, a double quote groups and is dropped (also in the
  // middle of an argument), a backslash inside quotes escapes the next character, and single
  // quotes are ordinary (https://nodejs.org/api/cli.html, NODE_OPTIONS; node.cc
  // ParseNodeOptionsEnvVar). Each form below was run on Node and does preload.
  it.each([
    ['quoted flag with =', () => `"--import"=${pathToFileURL(join(dir, 'pre.mjs')).href}`],
    ['quoted flag, separate value', () => `"--require" ${join(dir, 'pre.cjs')}`],
    ['quote in the middle of the flag', () => `--re"qui"re ${join(dir, 'pre.cjs')}`],
    ['escape inside quotes', () => `--re"\\qui"re ${join(dir, 'pre.cjs')}`],
    ['quoted -r', () => `"-r" "${join(dir, 'pre.cjs')}"`],
    ['whole flag=value quoted', () => `"--require=${join(dir, 'pre.cjs')}"`],
    ['quoted flag and quoted value', () => `"--import" "${pathToFileURL(join(dir, 'pre.mjs')).href}"`],
    ['empty quotes inside the flag', () => `--imp""ort=${pathToFileURL(join(dir, 'pre.mjs')).href}`],
    ['after a harmless flag', () => `--max-old-space-size=4096 --require ${join(dir, 'pre.cjs')}`],
  ])('%s is refused', (_name, opts) => {
    const r = run(opts());
    expect(existsSync(marker)).toBe(true);
    expect(denied(r.stdout)).toBe(true);
  });

  // A loader runs in its own thread, so a marker is not asserted for these; the block is.
  it.each([
    ['--loader=', () => `--loader=${pathToFileURL(join(dir, 'pre.mjs')).href}`],
    ['--loader value', () => `--loader ${pathToFileURL(join(dir, 'pre.mjs')).href}`],
    ['--experimental-loader=', () => `--experimental-loader=${pathToFileURL(join(dir, 'pre.mjs')).href}`],
    ['--experimental-loader quoted', () => `"--experimental-loader" ${pathToFileURL(join(dir, 'pre.mjs')).href}`],
    ['underscore spelling (Node reads _ as -)', () => `--experimental_loader=${pathToFileURL(join(dir, 'pre.mjs')).href}`],
  ])('%s is refused', (_name, opts) => {
    expect(denied(run(opts()).stdout)).toBe(true);
  });

  it.each(['elicitation/elicitation-guard', 'skill/review-post-gate'])('the %s hook refuses too', (hook) => {
    const r = run(`--require ${join(dir, 'pre.cjs')}`, hook);
    expect(denied(r.stdout)).toBe(true);
  });
});

describe('NODE_OPTIONS without a code preload', () => {
  it.each([
    ['unset', undefined],
    ['a heap flag', '--max-old-space-size=256'],
    ['a warnings flag', '--no-warnings'],
    ['a large heap flag', '--max-old-space-size=4096'],
    ['a value that contains the word import', '--title=import'],
    ['a quoted harmless flag', '"--no-warnings"'],
    ['a quoted value that names a preload flag', '--title="--require"'],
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
