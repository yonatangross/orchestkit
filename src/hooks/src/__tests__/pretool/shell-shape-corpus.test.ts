/**
 * Runs the shared shell shape corpus (#5688) through every guard that reads a shell command.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../../lib/shell-runs.js';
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
  vi.stubEnv('CLAUDE_HEADLESS', '');
  vi.stubEnv('CLAUDE_NONINTERACTIVE', '');
  vi.stubEnv('ORCHESTKIT_DEFER_TOOLS', '');
});

const input = (command: string): HookInput =>
  ({ tool_name: 'Bash', tool_input: { command }, cwd: repo, project_dir: repo, session_id: 's' }) as unknown as HookInput;

describe('shell shape corpus (#5688)', () => {
  it.each(SHELL_SHAPES.map((shape) => [shape.name, shape] as const))('%s', (_name, shape) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    const decision = guards(input(shape.command)).hookSpecificOutput?.permissionDecision ?? 'allow';
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'sdk-cli');
    const held = headlessDefer(input(shape.command)).hookSpecificOutput?.permissionDecision === 'defer';
    expect({ guards: decision, defer: held ? 'hold' : 'pass' }).toEqual({ guards: shape.guards, defer: shape.defer });
  });

  it('names every row once', () => {
    expect(new Set(SHELL_SHAPES.map((shape) => shape.name)).size).toBe(SHELL_SHAPES.length);
  });

  // Judged by main in 10.7 s, past the hook's 10 s timeout: each stage looked through all the stages after it.
  it('judges a pipeline of 16,000 stages in time, and holds it', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'sdk-cli');
    const started = performance.now();
    const result = guards(input(`cat <<E${' | cat'.repeat(16_000)} | bash\necho ok\nE`));
    expect(result.hookSpecificOutput?.permissionDecision).toBe('defer');
    expect(performance.now() - started).toBeLessThan(5000);
  });

  // The extended reading costs more work. It has limits of its own, so it cannot use up those of the first one.
  it('denies a delete after 4,000 segments that have two readings', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    const command = `${`bash -c "echo '$A'"; `.repeat(4000)}su -c 'rm -rf ~'`;
    // Only the counted work may stop the walk here, not the load of the machine.
    const deadline = LIMITS.deadline;
    LIMITS.deadline = 600_000;
    try {
      expect(guards(input(command)).hookSpecificOutput?.permissionDecision).toBe('deny');
    } finally {
      LIMITS.deadline = deadline;
    }
  });
});
