/**
 * Runs the shared shell shape corpus (#5688) through every guard that reads a shell command.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { headlessDefer } from '../../permission/headless-defer.js';
import { guards } from '../../pretool/guards.js';
import type { HookInput } from '../../types.js';
import { SHELL_SHAPES } from '../fixtures/shell-shape-corpus.js';

// A worktree outside every temp directory, so `~` is a home outside the worktree, as in guards.test.ts.
const base = mkdtempSync(join(process.cwd(), '.guard-test-'));
const repo = join(base, 'repo');
mkdirSync(join(repo, '.git'), { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));

beforeEach(() => {
  vi.stubEnv('CLAUDE_PROJECT_DIR', repo);
  if (process.env.ORK_VITEST_REAL_HOME) vi.stubEnv('HOME', process.env.ORK_VITEST_REAL_HOME);
  vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'sdk-cli');
  vi.stubEnv('ORCHESTKIT_DEFER_TOOLS', '');
});

const input = (command: string): HookInput =>
  ({ tool_name: 'Bash', tool_input: { command }, cwd: repo, project_dir: repo, session_id: 's' }) as unknown as HookInput;

describe('shell shape corpus (#5688)', () => {
  it.each(SHELL_SHAPES.filter((shape) => shape.guards).map((shape) => [shape.name, shape] as const))('guards: %s', (_name, shape) => {
    expect(guards(input(shape.command)).hookSpecificOutput?.permissionDecision ?? 'allow').toBe(shape.guards);
  });

  it.each(SHELL_SHAPES.filter((shape) => shape.defer).map((shape) => [shape.name, shape] as const))('deferral: %s', (_name, shape) => {
    const held = headlessDefer(input(shape.command)).hookSpecificOutput?.permissionDecision === 'defer';
    expect(held ? 'hold' : 'pass').toBe(shape.defer);
  });

  it('names every row once', () => {
    expect(new Set(SHELL_SHAPES.map((shape) => shape.name)).size).toBe(SHELL_SHAPES.length);
  });
});
