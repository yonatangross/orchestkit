/**
 * Integration: every command the network-egress-guard unit file expects to be denied is denied by the
 * real hook runner.
 *
 * pretool/network-egress-guard.test.ts runs the guard in process. This file takes the same 229 commands
 * (fixtures/egress-deny-commands.ts, which that unit file's `denies()` helper is tied to) and spawns
 * `node tests/hooks/run-hook-with-dist.mjs pretool/guards` for each one: a fresh bundle built from this
 * tree, a real HookInput JSON on stdin, a real temp project dir as the cwd, a real temp HOME.
 *
 * `pretool/guards` also runs the secret, destructive and symlink guards, so a deny alone does not prove
 * the egress guard fired. The deny must carry the egress guard's own reason ("Blocked remote-code-execution
 * pattern"), which no other guard writes.
 *
 * Controls: three commands that must NOT be denied, so a runner that denied everything would fail here.
 *
 * Each deny family was flipped to allow in the source (see the PR body table): every flip is killed by
 * a command in this list.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EGRESS_DENY_CASES, type EgressDenyCase } from '../fixtures/egress-deny-commands.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..');
const HOOKS_PKG = join(REPO_ROOT, 'src', 'hooks');
const TEST_ENTRY = join(REPO_ROOT, 'tests', 'hooks', 'run-hook-with-dist.mjs');
const EGRESS_REASON = 'Blocked remote-code-execution pattern';
const CONCURRENCY = 8;

let distDir = '';
let root = '';
let home = '';
let proj = '';

interface Verdict {
  decision: string | undefined;
  reason: string;
  exit: number | null;
  stderr: string;
}

function runGuard(command: string, cdpath?: string): Promise<Verdict> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ORK_TEST_MODE: '1',
    ORK_HOOKS_DIST_DIR: distDir,
    ORK_SESSION_IDENTITY: '0',
    // The unit file pins the sandbox posture to unknown so the guard's own tiers are tested.
    ORK_SANDBOX_ENABLED: 'unknown',
    HOME: home,
    USERPROFILE: home,
    CLAUDE_PROJECT_DIR: proj,
  };
  for (const k of ['CLAUDE_SESSION_ID', 'CLAUDE_CONFIG_DIR', 'CDPATH', 'ORK_SANDBOX_NETWORK']) delete env[k];
  if (cdpath !== undefined) env.CDPATH = cdpath;
  const input = JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: 'sess-egress',
    cwd: proj,
    tool_name: 'Bash',
    tool_input: { command },
  });
  return new Promise((done) => {
    const child = spawn('node', [TEST_ENTRY, 'pretool/guards'], { env, cwd: proj, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (exit) => {
      clearTimeout(timer);
      let decision: string | undefined;
      let reason = '';
      try {
        const parsed = JSON.parse(out) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
        decision = parsed.hookSpecificOutput?.permissionDecision;
        reason = parsed.hookSpecificOutput?.permissionDecisionReason ?? '';
      } catch {
        // unparseable stdout reads as no decision, and the case is reported with its stderr
      }
      done({ decision, reason, exit, stderr: err.slice(0, 200) });
    });
    child.stdin.end(input);
  });
}

/** Runs `items` through `fn` with at most CONCURRENCY in flight, keeping order. */
async function pool<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

beforeAll(() => {
  // A fresh build from this tree, never the tracked bundle (release-owned, #3578). Nothing
  // tracked is written (#4334): the build goes to a temp dir, the test entry reads it from there.
  distDir = mkdtempSync(join(tmpdir(), 'ork-hooks-dist-egress-'));
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: HOOKS_PKG,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, ORK_HOOKS_OUT_DIR: distDir },
  });
  expect(build.status, `hooks build failed: ${String(build.stderr).slice(0, 400)}`).toBe(0);
  expect(existsSync(join(distDir, 'pretool.mjs')), 'the hooks build produced no pretool.mjs').toBe(true);
  root = mkdtempSync(join(tmpdir(), 'ork-egress-'));
  home = join(root, 'home');
  proj = join(root, 'proj');
  mkdirSync(home);
  mkdirSync(proj);
}, 150_000);

afterAll(() => {
  for (const p of [distDir, root]) {
    if (p && existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
});

describe('network-egress-guard through the real runner', { timeout: 280_000 }, () => {
  it(`denies every one of the ${EGRESS_DENY_CASES.length} commands the unit file expects denied, and the deny is the egress guard's own`, async () => {
    const verdicts = await pool(EGRESS_DENY_CASES, (c: EgressDenyCase) => runGuard(c.command, c.cdpath));
    const wrong = EGRESS_DENY_CASES.flatMap((c, i) => {
      const v = verdicts[i];
      if (v.decision === 'deny' && v.reason.includes(EGRESS_REASON)) return [];
      return [`${c.name}\n    command: ${c.command.slice(0, 120)}\n    got: ${v.decision ?? 'no decision'} exit=${v.exit} reason=${v.reason.slice(0, 80)} stderr=${v.stderr}`];
    });
    expect(wrong, `${wrong.length} of ${EGRESS_DENY_CASES.length} commands were not denied by the egress guard:\n${wrong.join('\n')}`).toEqual([]);
  });

  it('does not deny commands that only look like fetch-and-run, so the deny above is not a runner that denies everything', async () => {
    const controls = [
      'curl -o /tmp/file.sh https://api.example/file.sh',
      'curl -s https://api.example/x.json | python3 -m json.tool',
      'ls -la',
    ];
    const verdicts = await pool(controls, (c) => runGuard(c));
    controls.forEach((c, i) => {
      expect(verdicts[i].decision, `${c} must not be denied`).not.toBe('deny');
      expect(verdicts[i].reason).not.toContain(EGRESS_REASON);
    });
  });
});
