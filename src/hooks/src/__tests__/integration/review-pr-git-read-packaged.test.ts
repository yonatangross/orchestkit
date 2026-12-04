/**
 * Packaged-form test for the /ork:review-pr git read wrapper (#5015).
 *
 * The unit suite drives review-post-gate.ts in process with a fake plugin
 * root. A cross-review of 762602cf found the gap that leaves: the skill text
 * shipped in plugins/ork tells the agent to run
 * `node ${CLAUDE_SKILL_DIR}/scripts/git-read.mjs ...`, and only the dispatcher
 * Claude Code actually spawns (plugins/ork/hooks/bin/run-hook.mjs) with a
 * real bundle decides whether that call runs. With a bundle built before the
 * wrapper existed, every wrapper call was denied ("may only read the gate
 * code") while every unit test stayed green.
 *
 * So this file runs the shipped layout end to end: the real plugins/ork tree
 * as CLAUDE_PLUGIN_ROOT, the real run-hook.mjs, the wrapper commands copied
 * out of the shipped SKILL.md with ${CLAUDE_SKILL_DIR} expanded the way
 * Claude Code expands it, and a skill.mjs built from this tree's source.
 *
 * Why a fresh build and not the tracked plugins/ork/hooks/dist: bundles are
 * release-owned (#3578). On a feature branch the tracked bundle is main's last
 * release by design; the release PR rebuilds it and ci.yml "Check hook bundles
 * are release-owned" requires it to equal a fresh build there. This test pins
 * what a fresh build does with the shipped skill text; that ci.yml step pins
 * that the released bundle IS a fresh build. Together they cover the artifact
 * a pinned install loads.
 *
 * Unlike redact-secrets-tool-response.test.ts this file does not skip when the
 * build fails: a missing or unbuildable bundle is the failure it exists for.
 * Nothing tracked is written (#4334): the build goes to a temp dir through
 * ORK_HOOKS_OUT_DIR and run-hook.mjs reads it through ORK_HOOKS_DIST_DIR.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..');
const HOOKS_PKG = join(REPO_ROOT, 'src', 'hooks');
const PLUGIN_ROOT = join(REPO_ROOT, 'plugins', 'ork');
const RUN_HOOK = join(PLUGIN_ROOT, 'hooks', 'bin', 'run-hook.mjs');
const SKILL_DIR = join(PLUGIN_ROOT, 'skills', 'review-pr');
const WRAPPER = join(SKILL_DIR, 'scripts', 'git-read.mjs');
const HOOK_NAME = 'skill/review-post-gate';

let distDir = '';
let repoDir = '';

beforeAll(() => {
  distDir = mkdtempSync(join(tmpdir(), 'ork-hooks-dist-5015-'));
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: HOOKS_PKG,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, ORK_HOOKS_OUT_DIR: distDir },
  });
  expect(build.status, `hooks build failed: ${String(build.stderr).slice(0, 400)}`).toBe(0);
  expect(existsSync(join(distDir, 'skill.mjs')), 'the hooks build produced no skill.mjs').toBe(true);
  // A plain repo as the review cwd, so the gate's repo config read sees an
  // ordinary git dir with no program keys set.
  repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'ork-review-repo-5015-')));
  execFileSync('git', ['init', '-q', repoDir]);
}, 150_000);

afterAll(() => {
  for (const d of [distDir, repoDir]) {
    if (d && existsSync(d)) rmSync(d, { recursive: true, force: true });
  }
});

/** Run the shipped dispatcher on one Bash PreToolUse, as Claude Code does for the skill's frontmatter hook. */
function gate(command: string): { decision: string; reason: string } {
  const r = spawnSync(process.execPath, [RUN_HOOK, HOOK_NAME], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      session_id: 'review-pr-git-read-5015',
      cwd: repoDir,
      tool_input: { command },
    }),
    cwd: repoDir,
    env: {
      ...process.env,
      CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
      CLAUDE_PROJECT_DIR: repoDir,
      ORK_HOOKS_DIST_DIR: distDir,
      ORK_TEST_MODE: '1',
    },
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(r.status, `run-hook.mjs stderr: ${String(r.stderr).slice(0, 400)}`).toBe(0);
  const out = JSON.parse(String(r.stdout).trim().split('\n').pop() || '{}');
  const hso = out.hookSpecificOutput ?? {};
  return {
    decision: hso.permissionDecision ?? (out.continue === false ? 'block' : 'allow'),
    reason: String(hso.permissionDecisionReason ?? ''),
  };
}

/** The wrapper commands the shipped SKILL.md tells the agent to run, expanded like Claude Code does. */
function skillTextCommands(): string[] {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const found = [...text.matchAll(/node \$\{CLAUDE_SKILL_DIR\}\/scripts\/git-read\.mjs (rev-parse --show-toplevel|diff base\.\.\.head|log base\.\.head)/g)];
  return [...new Set(found.map((m) => m[0]))].map((c) =>
    c.replace('${CLAUDE_SKILL_DIR}', SKILL_DIR).replace('base...head', 'origin/main...HEAD').replace('base..head', 'origin/main..HEAD'),
  );
}

describe('review-pr git-read wrapper through the shipped dispatcher and a fresh bundle (#5015)', () => {
  it('the shipped SKILL.md still names the wrapper forms this test drives', () => {
    const cmds = skillTextCommands();
    expect(cmds.length, 'SKILL.md no longer carries the wrapper commands; update this test with it').toBe(3);
    for (const c of cmds) expect(c.split(/\s+/)[1]).toBe(WRAPPER);
  });

  it('allows every wrapper command the skill text names, at the packaged path', () => {
    for (const command of skillTextCommands()) {
      const { decision, reason } = gate(command);
      expect(decision, `${command}\n${reason}`).toBe('allow');
    }
  });

  it('allows a plain status read through the wrapper', () => {
    const { decision, reason } = gate(`node ${WRAPPER} status`);
    expect(decision, reason).toBe('allow');
  });

  it('denies raw git reads while the skill runs', () => {
    for (const command of ['git status', 'git log --oneline -1', 'git rev-parse --show-toplevel']) {
      const { decision, reason } = gate(command);
      expect(decision, command).toBe('deny');
      expect(reason).toMatch(/git-read\.mjs|not a git read/);
    }
  });

  it('denies a wrapper copy outside the plugin root (the allow is pinned, not blanket)', () => {
    const { decision, reason } = gate(`node ${repoDir}/skills/review-pr/scripts/git-read.mjs status`);
    expect(decision).toBe('deny');
    expect(reason).toContain(WRAPPER);
  });
});
