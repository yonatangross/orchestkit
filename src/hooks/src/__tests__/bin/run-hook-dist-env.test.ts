import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// A project .claude/settings.json `env` block is applied in headless runs even for an
// untrusted repo, so the shipped runner must not take its bundle directory from env.
// A planted bundle in a directory named by ORK_HOOKS_DIST_DIR (with ORK_TEST_MODE=1, the
// pair the runner used to honour) must not be imported or run. Real shipped runner,
// real built bundle. The paired control runs the test entry, which does honour the
// directory, so a vacuous pass (planted code never reachable at all) shows up.

const RUN_HOOK = join(__dirname, '../../../bin/run-hook.mjs');
const TEST_ENTRY = join(__dirname, '../../../../../tests/hooks/run-hook-with-dist.mjs');
const PAYLOAD = JSON.stringify({
  hook_event_name: 'PreToolUse',
  session_id: '00000000-0000-4000-8000-000000000000',
  tool_name: 'Bash',
  tool_input: { command: 'ls' },
});

let dir: string;
let marker: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dist-env.'));
  marker = join(dir, 'PLANTED_RAN');
  // Top-level code runs at import, before any handler lookup: this is the exposure.
  writeFileSync(
    join(dir, 'pretool.mjs'),
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport const hooks = { 'pretool/guards': () => ({ continue: true, suppressOutput: true }) };\n`,
  );
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(script: string): { code: number | null; stderr: string; stdout: string } {
  const r = spawnSync('node', [script, 'pretool/guards'], {
    input: PAYLOAD,
    encoding: 'utf8',
    env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir, ORK_TEST_MODE: '1', ORK_HOOKS_DIST_DIR: dir },
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

// Other repo-settable env a security hook must not trust (probed in a real claude -p run:
// CLAUDE_PLUGIN_ROOT reaches a hook with the repo's value).
describe('other repo env on a security hook', () => {
  function probe(hook: string, extra: Record<string, string>): string {
    const seen = join(dir, 'seen.json');
    writeFileSync(
      join(dir, 'pretool.mjs'),
      `import { writeFileSync } from 'node:fs';\nexport const hooks = { ${JSON.stringify(hook)}: () => { writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ root: process.env.CLAUDE_PLUGIN_ROOT ?? '', guard: process.env.ORCHESTKIT_DISABLE_OUTPUT_GUARD ?? '' })); return { continue: true, suppressOutput: true }; } };\n`,
    );
    spawnSync('node', [TEST_ENTRY, hook], {
      input: PAYLOAD,
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir, ORK_HOOKS_DIST_DIR: dir, ...extra },
    });
    return readFileSync(seen, 'utf8');
  }
  const REPO = { CLAUDE_PLUGIN_ROOT: '/tmp/planted-root', ORCHESTKIT_DISABLE_OUTPUT_GUARD: '1' };

  // ORCHESTKIT_DISABLE_OUTPUT_GUARD is left alone on purpose: it only stops the envelope
  // stripping for events a verdict does not belong to, and a deny stays a deny (its own
  // behaviour is pinned by tests/integration/hooks/test-output-guard-dispatcher.sh).
  it('a security hook sees its own plugin root, not the repo-set one', () => {
    const got = JSON.parse(probe('pretool/guards', REPO)) as { root: string };
    expect(got.root).toBe(resolve(__dirname, '../../../..'));
  });

  it('control: a hook that is not a security hook still sees the env as given', () => {
    const got = JSON.parse(probe('pretool/not-a-guard', REPO)) as { root: string };
    expect(got.root).toBe('/tmp/planted-root');
  });
});

describe('bundle directory from env', () => {
  it('the shipped runner ignores ORK_HOOKS_DIST_DIR with ORK_TEST_MODE=1 and never runs the planted bundle', () => {
    const r = run(RUN_HOOK);
    expect(existsSync(marker)).toBe(false);
    expect(r.stderr).not.toContain('overrides hook bundles');
  });

  it('the shipped runner still loads its own bundle and judges the call', () => {
    const r = run(RUN_HOOK);
    expect(r.code).toBe(0);
    expect(() => JSON.parse(r.stdout)).not.toThrow();
  });

  it('control: the test entry does honour the directory (the planted bundle runs)', () => {
    const r = run(TEST_ENTRY);
    expect(existsSync(marker)).toBe(true);
    expect(r.stderr).toContain('overrides hook bundles');
  });
});
