/**
 * Home dir guard for the hooks vitest suite (came out of the PR #5671 review).
 *
 * Why: run-hook.mjs and many libs read and write under ~/.claude (hook-overrides.json,
 * analytics/hook-timing.jsonl, ...). A test that spawns the runner with the developer's real home
 * dir reads their config and appends rows to their real analytics. #5671's first head did exactly
 * that (21 rows per run), and nothing failed.
 *
 * Two layers, both wired in vitest.config.ts:
 *   1. Prevent: vitest.setup.ts points HOME, USERPROFILE and CLAUDE_CONFIG_DIR at a per-test-file
 *      temp dir, so os.homedir() and every spawned child land in a sandbox.
 *   2. Detect: home-guard-global-setup.ts fingerprints the REAL ~/.claude files before the run and
 *      compares after it (this module), for a test that reaches the real dir by an absolute path
 *      (os.userInfo().homedir, a hard-coded path) and so bypasses layer 1.
 *
 * Detection rules. ~/.claude/hook-overrides.json is written by nobody during a run, so any change
 * fails. ~/.claude/analytics/hook-timing.jsonl is appended by every live Claude session on a dev
 * machine, so growth there cannot be pinned on a test; it fails only in strict mode (CI, or
 * ORK_HOME_GUARD=strict), where the runner has no other writer. Enforced by
 * src/__tests__/home-guard.test.ts, which plants each violation and a clean control.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface FileState {
  exists: boolean;
  size: number;
  /** sha256 of the content, only for the small config file (the timing log is compared by size). */
  digest: string;
}

export interface HomeSnapshot {
  overrides: FileState;
  timing: FileState;
}

const OVERRIDES = ['.claude', 'hook-overrides.json'];
const TIMING = ['.claude', 'analytics', 'hook-timing.jsonl'];

function state(file: string, digest: boolean): FileState {
  if (!existsSync(file)) return { exists: false, size: 0, digest: '' };
  const st = statSync(file);
  return {
    exists: true,
    size: st.size,
    digest: digest ? createHash('sha256').update(readFileSync(file)).digest('hex') : '',
  };
}

export function snapshotRealHome(realHome: string): HomeSnapshot {
  return {
    overrides: state(join(realHome, ...OVERRIDES), true),
    timing: state(join(realHome, ...TIMING), false),
  };
}

/** Every way the real ~/.claude changed between two snapshots, as readable lines. Empty means clean. */
export function compareRealHome(before: HomeSnapshot, after: HomeSnapshot, strict: boolean): string[] {
  const problems: string[] = [];
  if (before.overrides.exists !== after.overrides.exists || before.overrides.digest !== after.overrides.digest) {
    problems.push('~/.claude/hook-overrides.json changed during the run');
  }
  if (strict && (before.timing.exists !== after.timing.exists || before.timing.size !== after.timing.size)) {
    problems.push(`~/.claude/analytics/hook-timing.jsonl went from ${before.timing.size} to ${after.timing.size} bytes during the run`);
  }
  return problems;
}

export function isStrict(env: NodeJS.ProcessEnv): boolean {
  return env.ORK_HOME_GUARD === 'strict' || env.GITHUB_ACTIONS === 'true';
}
