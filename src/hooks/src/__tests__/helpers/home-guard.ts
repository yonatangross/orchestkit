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
 *   2. Detect: home-guard-global-setup.ts fingerprints the REAL ~/.claude before the run and
 *      compares after it (this module), for a test that reaches the real dir by an absolute path
 *      (os.userInfo().homedir, a hard-coded path) and so bypasses layer 1.
 *
 * Detection rules.
 *   - Strict mode (CI, or ORK_HOME_GUARD=strict): the whole ~/.claude tree is fingerprinted (every
 *     file: relative path and size). Any file added, removed or resized fails the run. A runner has
 *     no other writer, so this costs no flakes there.
 *   - Local mode: only ~/.claude/hook-overrides.json is checked (existence and sha256), because every
 *     live Claude session on a dev machine appends to analytics/hook-timing.jsonl and rewrites other
 *     files under ~/.claude, so growth there cannot be pinned on a test. The one local flake path is
 *     someone editing hook-overrides.json during a run; no hook code writes it at runtime.
 *   - Strict mode follows symlinks and has no size or depth cap: free on a runner, but a local
 *     ORK_HOME_GUARD=strict on a real ~/.claude walks the plugin cache and every project log.
 *   - The property and bench configs share vitest.setup.ts, so they get the isolation (layer 1) but not
 *     the detection (layer 2), which is wired in the main config only.
 * Enforced by src/__tests__/home-guard.test.ts, which plants each violation and a clean control.
 */
import { createHash } from 'node:crypto';
import { type Stats, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface HomeSnapshot {
  /** hook-overrides.json: undefined when absent, else the sha256 of its content. */
  overrides: string | undefined;
  /** Every file under ~/.claude as relative path to size. Empty unless the snapshot was strict. */
  tree: Map<string, number>;
}

const OVERRIDES = ['.claude', 'hook-overrides.json'];

function walk(root: string, rel: string, out: Map<string, number>): void {
  let entries: string[];
  try {
    entries = readdirSync(join(root, rel));
  } catch {
    return;
  }
  for (const name of entries) {
    const next = rel ? `${rel}/${name}` : name;
    let st: Stats;
    try {
      st = statSync(join(root, next));
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(root, next, out);
    else out.set(next, st.size);
  }
}

export function snapshotRealHome(realHome: string, strict: boolean): HomeSnapshot {
  const overridesFile = join(realHome, ...OVERRIDES);
  const tree = new Map<string, number>();
  if (strict) walk(join(realHome, '.claude'), '', tree);
  return {
    overrides: existsSync(overridesFile) ? createHash('sha256').update(readFileSync(overridesFile)).digest('hex') : undefined,
    tree,
  };
}

/** Every way the real ~/.claude changed between two snapshots, as readable lines. Empty means clean. */
export function compareRealHome(before: HomeSnapshot, after: HomeSnapshot): string[] {
  const problems: string[] = [];
  if (before.overrides !== after.overrides) problems.push('~/.claude/hook-overrides.json changed during the run');
  const seen = new Set([...before.tree.keys(), ...after.tree.keys()]);
  for (const file of [...seen].sort()) {
    const was = before.tree.get(file);
    const now = after.tree.get(file);
    if (was === now) continue;
    if (was === undefined) problems.push(`~/.claude/${file} was created (${now} bytes)`);
    else if (now === undefined) problems.push(`~/.claude/${file} was removed`);
    else problems.push(`~/.claude/${file} went from ${was} to ${now} bytes`);
  }
  return problems;
}

export function isStrict(env: NodeJS.ProcessEnv): boolean {
  return env.ORK_HOME_GUARD === 'strict' || env.GITHUB_ACTIONS === 'true';
}

/**
 * Which dir counts as the "real" home. ORK_VITEST_REAL_HOME points the guard at a scratch dir for the
 * self-test and the plant proof; on a CI runner it is ignored, so a workflow cannot aim the guard at an
 * empty dir and turn it off.
 */
export function realHomeFor(env: NodeJS.ProcessEnv, osHome: string): string {
  if (env.GITHUB_ACTIONS === 'true') return osHome;
  return env.ORK_VITEST_REAL_HOME || osHome;
}
