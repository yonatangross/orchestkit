/**
 * Runs the shared shell shape corpus (#5688) through every guard that reads a shell command.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectUnderMs } from '../helpers/speed-limit.js';
import { LIMITS } from '../../lib/shell-runs.js';
import { headlessDefer } from '../../permission/headless-defer.js';
import { guards, GUARDS } from '../../pretool/guards.js';
import type { HookInput } from '../../types.js';
import pins from '../fixtures/first-reading-pins.json' with { type: 'json' };
import { guardBudgetCases, longScripts, NEAR_LIMIT_WORDS, nearWorkLimit } from '../fixtures/near-limit-commands.js';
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

/** Runs `body` and gives the CPU time it took in milliseconds. Wall time would measure the load of the machine too. */
function cpuMs(body: () => void): number {
  const started = process.cpuUsage();
  withFixedClock(body);
  const { user, system } = process.cpuUsage(started);
  return (user + system) / 1000;
}
/** For the long commands: a loaded machine under coverage may need more wall time than the default of 5 s. */
const ROOM = 30_000;

// Freeze only the guard budget. The independent speed check still measures real CPU.
function withFixedClock(body: () => void): void {
  const clock = vi.spyOn(LIMITS, 'now').mockReturnValue(0);
  try {
    body();
  } finally {
    clock.mockRestore();
  }
}

describe('one budget for the guard chain (#5898)', () => {
  it('does not charge scheduler pauses to the CPU budget of a walk or the chain', () => {
    let elapsed = 0;
    const wall = vi.spyOn(performance, 'now').mockImplementation(() => (elapsed += 400));
    try {
      const before = LIMITS.now();
      expect(LIMITS.now() - before).toBeLessThan(300);
      expect(guards(input('git status'), undefined, 200, 8000).hookSpecificOutput).toBeUndefined();
    } finally {
      wall.mockRestore();
    }
  });

  it.each([['cli', 'ask'], ['sdk-cli', 'defer']])('keeps the %s decision at the walk limit', (entrypoint, decision) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', entrypoint);
    let elapsed = 0;
    const clock = vi.spyOn(LIMITS, 'now').mockImplementation(() => (elapsed += LIMITS.deadline + 1));
    try {
      const result = guards(input('git status'), undefined, 100_000);
      expect(result.hookSpecificOutput?.permissionDecision).toBe(decision);
      expect(result.hookSpecificOutput?.permissionDecisionReason).toContain('300 ms CPU');
      // A stopped walk must not prevent another guard from denying the call.
      expect(guards(input('rm -rf /'), undefined, 100_000).hookSpecificOutput?.permissionDecision).toBe('deny');
    } finally {
      clock.mockRestore();
    }
  });

  it('starts each CPU budget at entry on the current thread', () => {
    if (!process.threadCpuUsage) return;
    const thread = vi.spyOn(process, 'threadCpuUsage').mockReturnValue({ user: 4_000_000, system: 1_000_000 });
    const other = vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({ user: 90_000_000, system: 0 }));
    try {
      expect(LIMITS.now()).toBe(5000);
      expect(guards(input('git status')).hookSpecificOutput).toBeUndefined();
      thread.mockReturnValue({ user: 14_000_000, system: 2_000_000 });
      expect(guards(input('git status')).hookSpecificOutput).toBeUndefined();
      expect(other).not.toHaveBeenCalled();
    } finally {
      other.mockRestore();
      thread.mockRestore();
    }
  });

  it('charges CPU across guards even when no single check runs out of time', () => {
    let used = 0;
    const clock = vi.spyOn(LIMITS, 'now').mockImplementation(() => used);
    const checks = GUARDS.map(guard => vi.spyOn(guard, 'fn').mockImplementation(() => {
      used += 250;
      return { continue: true, suppressOutput: true };
    }));
    try {
      const answer = guards(input('git status'), undefined, 1000);
      expect(answer.hookSpecificOutput?.permissionDecision).toBe('deny');
      expect(answer.hookSpecificOutput?.permissionDecisionReason).toContain('shared 1000 ms CPU limit');
      expect(checks[4]).not.toHaveBeenCalled();
    } finally {
      for (const check of checks) check.mockRestore();
      clock.mockRestore();
    }
  });

  it.each(['loop', 'regexp', 'wait'])('interrupts a synchronous %s at the wall cap and denies', (kind) => {
    let finished = false;
    const slow = vi.spyOn(GUARDS[0], 'fn').mockImplementation(() => {
      // Bound the controls independently in case the interrupt breaks.
      if (kind === 'wait') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      // One greedy scan per starting offset. Bounded even without the interrupt.
      if (kind === 'regexp') /a*b/.test('a'.repeat(20_000));
      if (kind === 'loop') {
        const end = performance.now() + 500;
        while (performance.now() < end) { /* no event loop turn */ }
      }
      finished = true;
      return { continue: true };
    });
    try {
      const result = guards(input('echo ok'), undefined, 2000, 40);
      expect(result.hookSpecificOutput?.permissionDecision).toBe('deny');
      expect(result.hookSpecificOutput?.permissionDecisionReason).toContain('watchdog');
      expect(result.hookSpecificOutput?.permissionDecisionReason).not.toMatch(/approval|split/i);
      expect(slow).toHaveBeenCalledOnce();
      expect(finished).toBe(false);
    } finally {
      slow.mockRestore();
    }
  });

  it('denies even a harmless command at the default elapsed deadline', () => {
    const wall = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(8000);
    try {
      const result = guards(input('git status')).hookSpecificOutput;
      expect(result?.permissionDecision).toBe('deny');
      expect(result?.permissionDecisionReason).toContain('watchdog');
    } finally {
      wall.mockRestore();
    }
  });

  const padded = guardBudgetCases().find(c => c.name === 'padded segments')!.command;
  const withWrite = padded.replace(/terraform apply$/, 'echo x > .env.prod');

  it('passes the complete padded command interactively and still reads its last segment', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    expect(padded).toHaveLength(496_017);
    // Isolate complete parsing from runner speed, including under coverage.
    withFixedClock(() => {
      expect(guards(input(padded)).hookSpecificOutput).toBeUndefined();
      expect(guards(input(withWrite)).hookSpecificOutput?.permissionDecision).toBe('ask');
    });
  }, ROOM);

  it.each([
    ['cli', 'apply', padded, 'ask'],
    ['cli', 'write', withWrite, 'ask'],
    ['sdk-cli', 'apply', padded, 'defer'],
    ['sdk-cli', 'write', withWrite, 'defer'],
  ])('holds the padded %s command ending in %s when a walk times out', (mode, _ending, command, decision) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', mode);
    let elapsed = 0;
    const clock = vi.spyOn(LIMITS, 'now').mockImplementation(() => (elapsed += LIMITS.deadline + 1));
    try {
      const stopped = guards(input(command), undefined, 100_000).hookSpecificOutput;
      expect(stopped?.permissionDecision).toBe(decision);
      expect(stopped?.permissionDecisionReason).toBe('A shell walk reached its 300 ms CPU limit.');
    } finally {
      clock.mockRestore();
    }
  }, ROOM);

  it.each(guardBudgetCases().map(({ name, command }) => [name, command] as const))('finishes near the input cap with %s', (_name, command) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'sdk-cli');
    const payload = input(command);
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(512 * 1024);
    // Freeze only the CPU budget. A blocking wait must still fail at the real wall cap.
    let result: ReturnType<typeof guards>['hookSpecificOutput'];
    const wall = performance.now();
    const spent = cpuMs(() => { result = guards(payload).hookSpecificOutput; });
    const elapsed = performance.now() - wall;
    expectUnderMs(spent, 2000);
    expect(result?.permissionDecision, result?.permissionDecisionReason).toBe('defer');
    expect(elapsed).toBeLessThan(8000);
  }, 120_000);
});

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

  // The hook reads up to 512 KiB and has 10 s. Reading the values of one such script took 14.7 s at 867ab093.
  it.each(longScripts(500_000).map((long) => [long.name, long.command] as const))('stops a delete after 500 KB of %s in time', (_name, command) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'sdk-cli');
    let decision: string | undefined;
    const spent = cpuMs(() => (decision = guards(input(command)).hookSpecificOutput?.permissionDecision));
    expect(decision).toBe('deny');
    expectUnderMs(spent, 5000);
  }, ROOM);

  it('denies near the work limit wherever the first reading still gets to the delete', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    withFixedClock(() => {
      const decisions = NEAR_LIMIT_WORDS.map((words) => guards(input(nearWorkLimit(words))).hookSpecificOutput?.permissionDecision);
      expect(decisions).toEqual(NEAR_LIMIT_WORDS.map((words) => (pins.nearLimit[`${words}` as keyof typeof pins.nearLimit].endsWith('true') ? 'deny' : 'ask')));
    });
  }, ROOM);

  // Judged by main in 10.7 s, past the hook's 10 s timeout: each stage looked through all the stages after it.
  it('judges a pipeline of 16,000 stages in time, and holds it', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'sdk-cli');
    let decision: string | undefined;
    const spent = cpuMs(() => (decision = guards(input(`cat <<E${' | cat'.repeat(16_000)} | bash\necho ok\nE`)).hookSpecificOutput?.permissionDecision));
    expect(decision).toBe('defer');
    expectUnderMs(spent, 5000);
  }, ROOM);

  // The extended reading costs more work. It has limits of its own, so it cannot use up those of the first one.
  it('denies a delete after 4,000 segments that have two readings', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    const command = `${`bash -c "echo '$A'"; `.repeat(4000)}su -c 'rm -rf ~'`;
    // Only the counted work may stop the walk here, not the load of the machine.
    withFixedClock(() => {
      expect(guards(input(command)).hookSpecificOutput?.permissionDecision).toBe('deny');
    });
  }, ROOM);
});
