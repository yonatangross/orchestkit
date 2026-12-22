/**
 * Integration: the MCP output redactor is opt-in (directory readiness).
 *
 * Claude Code cannot register a hook conditionally, so posttool/mcp-output-transform stays in
 * hooks.json and bin/run-hook.mjs exits before reading stdin unless the plugin option
 * mcp_output_redaction is on (exported as CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION).
 *
 * "Before reading stdin" is proven, not assumed: the runner warns on stderr when stdin stays open
 * with no bytes for 100 ms. With the option off and stdin left open, that warning never appears and
 * the process exits; with it on, the same open stdin produces the warning, so the probe can tell
 * the two paths apart. Every OPT_IN_HOOKS key in the runner must also be declared in
 * manifests/ork-guards.json userConfig, or users could never turn the hook on.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..');
const RUNNER = join(REPO_ROOT, 'src', 'hooks', 'bin', 'run-hook.mjs');
const HOOK = 'posttool/mcp-output-transform';
const scratch: string[] = [];

function dirs(): { home: string; proj: string; tmp: string } {
  const root = mkdtempSync(join(tmpdir(), 'ork-optin-'));
  scratch.push(root);
  const d = { home: join(root, 'home'), proj: join(root, 'proj'), tmp: join(root, 'tmp') };
  for (const p of Object.values(d)) mkdirSync(p);
  return d;
}

function env(d: { home: string; proj: string; tmp: string }, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: d.home, USERPROFILE: d.home, CLAUDE_PROJECT_DIR: d.proj, TMPDIR: d.tmp, ORK_TEST_MODE: '1', ...extra };
  for (const k of ['CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION', 'CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS', 'CLAUDE_SESSION_ID']) {
    if (!(k in extra)) delete e[k];
  }
  return e;
}

/** Spawn the runner with stdin held open and never written; collect what it prints within `ms`. */
function openStdin(e: NodeJS.ProcessEnv, ms: number, runner = RUNNER): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const p = spawn(process.execPath, [runner, HOOK], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (b) => (stdout += b));
    p.stderr.on('data', (b) => (stderr += b));
    const t = setTimeout(() => p.kill('SIGKILL'), ms);
    p.on('close', (code) => {
      clearTimeout(t);
      done({ code, stdout, stderr });
    });
  });
}

const tree = (root: string): string[] =>
  existsSync(root) ? readdirSync(root, { recursive: true }).map(String).filter((f) => !f.endsWith('/')) : [];

afterAll(() => {
  for (const p of scratch) rmSync(p, { recursive: true, force: true });
});

/** What the runner writes when it waited for an input that never came. */
const LATE = 'The complete input did not arrive in time';

describe('the MCP output redactor is off unless the plugin option turns it on', () => {
  it('off by default: exits before reading stdin, prints the no-op envelope, writes nothing', async () => {
    const d = dirs();
    const r = await openStdin(env(d), 8_000);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ continue: true, suppressOutput: true });
    expect(r.stderr).not.toContain(LATE);
    expect(tree(d.home)).toEqual([]);
    expect(tree(d.proj)).toEqual([]);
    expect(tree(d.tmp)).toEqual([]);
  }, 20_000);

  it('off, a real MCP result with an email passes through unchanged', () => {
    const d = dirs();
    const input = JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's-off', tool_name: 'mcp__x__y', tool_input: {}, tool_response: `${'x'.repeat(3000)} a@b.com` });
    const r = spawnSync(process.execPath, [RUNNER, HOOK], { input, env: env(d), encoding: 'utf8', timeout: 15_000 });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ continue: true, suppressOutput: true });
    expect(tree(d.home)).toEqual([]);
  }, 20_000);

  it.each(['false', '0', ''])('a value of %j keeps it off', async (v) => {
    const d = dirs();
    const r = await openStdin(env(d, { CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION: v }), 8_000);
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain(LATE);
  }, 20_000);

  it('on with a compatible bundle: the runner goes on to read stdin (the probe sees the open-stdin notice)', async () => {
    const d = dirs();
    // The release-owned bundle in the checkout can predate the retention option.
    const dist = mkdtempSync(join(tmpdir(), 'ork-optin-dist-'));
    scratch.push(dist);
    await build({
      entryPoints: [join(REPO_ROOT, 'src/hooks/src/entries/posttool.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: join(dist, 'posttool.mjs'),
    });
    const e = env(d, { CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION: 'true', ORK_HOOKS_DIST_DIR: dist });
    const r = await openStdin(e, 8_000, join(REPO_ROOT, 'tests/hooks/run-hook-with-dist.mjs'));
    expect(r.stderr).toContain(LATE);
  }, 20_000);

  it('every opt-in key in the runner is a boolean userConfig option, off by default, in manifests/ork-guards.json', () => {
    const runner = readFileSync(RUNNER, 'utf8');
    const block = runner.match(/const OPT_IN_HOOKS = \{([^}]*)\}/);
    expect(block, 'OPT_IN_HOOKS not found in run-hook.mjs').not.toBeNull();
    const keys = [...(block?.[1] ?? '').matchAll(/:\s*'CLAUDE_PLUGIN_OPTION_([A-Z0-9_]+)'/g)].map((m) => m[1]);
    expect(keys).toEqual(['MCP_OUTPUT_REDACTION']);
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'manifests', 'ork-guards.json'), 'utf8')) as {
      userConfig?: Record<string, { type: string; default?: unknown }>;
    };
    for (const k of [...keys, 'MCP_KEEP_SECRET_RESULTS']) {
      const opt = manifest.userConfig?.[k.toLowerCase()];
      expect(opt, `${k.toLowerCase()} missing from manifests/ork-guards.json userConfig`).toBeDefined();
      expect(opt?.type).toBe('boolean');
      expect(opt?.default).toBe(false);
    }
  });
});
