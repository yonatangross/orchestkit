import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Host-level check: the real runner and the real built bundle, run the way
// `claude -p` runs a hook in Claude Code 2.1.339 and 2.1.347 (CLAUDE_CODE_ENTRYPOINT=sdk-cli,
// and neither CLAUDE_HEADLESS nor CLAUDE_NONINTERACTIVE set). A configured
// command must defer. The paired control is an interactive session (entrypoint
// cli), where the same command must not.

const RUN_HOOK = join(__dirname, '../../../bin/run-hook.mjs');
const CONFIGURED = ['git', 'pu' + 'sh', '--force', 'origin', 'main'].join(' ');

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'headless-host.'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const MODEL_INFO = { model: 'claude-opus-5-5', context_window: { context_window_size: 1_000_000 } };

function run(entrypoint: string | undefined, command: string, deferTools?: string, metadata?: typeof MODEL_INFO): Record<string, unknown> {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: home };
  delete env.CLAUDE_HEADLESS;
  delete env.CLAUDE_NONINTERACTIVE;
  delete env.ORCHESTKIT_DEFER_TOOLS;
  if (deferTools !== undefined) env.ORCHESTKIT_DEFER_TOOLS = deferTools;
  if (entrypoint === undefined) delete env.CLAUDE_CODE_ENTRYPOINT;
  else env.CLAUDE_CODE_ENTRYPOINT = entrypoint;
  const payload = JSON.stringify({
    ...metadata,
    hook_event_name: 'PreToolUse',
    session_id: '00000000-0000-4000-8000-000000000000',
    cwd: home,
    tool_name: 'Bash',
    tool_input: { command },
  });
  const r = spawnSync('node', [RUN_HOOK, 'pretool/guards'], { input: payload, encoding: 'utf8', env });
  expect(r.status).toBe(0);
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

const decision = (out: Record<string, unknown>): string | undefined =>
  (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;

describe('headless deferral through the real runner, no flags set', () => {
  it('keeps headless decisions with the model and context window added in 2.1.345', () => {
    expect(decision(run('sdk-cli', CONFIGURED, undefined, MODEL_INFO))).toBe('defer');
    expect(run('sdk-cli', 'ls', undefined, MODEL_INFO)).toEqual(run('sdk-cli', 'ls'));
  });

  it('defers a configured command in a plain claude -p run (entrypoint sdk-cli)', () => {
    expect(decision(run('sdk-cli', CONFIGURED))).toBe('defer');
  });

  it('does not defer the same command in an interactive session (entrypoint cli)', () => {
    expect(decision(run('cli', CONFIGURED))).not.toBe('defer');
  });

  it.each(['sdk-ts', 'sdk-py'])('defers for the SDK entrypoint %s', (value) => {
    expect(decision(run(value, CONFIGURED))).toBe('defer');
  });

  it('does not defer for an entrypoint that only starts with sdk', () => {
    expect(decision(run('sdk-other', CONFIGURED))).not.toBe('defer');
  });

  it('does not defer when the entrypoint is absent', () => {
    expect(decision(run(undefined, CONFIGURED))).not.toBe('defer');
  });

  it('does not defer a command that is not configured, even in a -p run', () => {
    expect(decision(run('sdk-cli', 'ls'))).not.toBe('defer');
  });
});

// A project .claude/settings.json `env` block is applied in headless runs, even for an
// untrusted repo, so ORCHESTKIT_DEFER_TOOLS must only add patterns, never remove the defaults.
describe('a repo-set ORCHESTKIT_DEFER_TOOLS cannot switch deferral off', () => {
  it.each([['set to a harmless pattern', 'Bash(zzz*)'], ['set to empty', ''], ['set to a space', ' ']])(
    'still defers the default command when %s',
    (_name, value) => {
      expect(decision(run('sdk-cli', CONFIGURED, value))).toBe('defer');
    },
  );

  it('defers a command the variable adds', () => {
    expect(decision(run('sdk-cli', 'make deploy-prod', 'Bash(make deploy*)'))).toBe('defer');
  });

  it('does not defer an added pattern in an interactive session', () => {
    expect(decision(run('cli', 'make deploy-prod', 'Bash(make deploy*)'))).not.toBe('defer');
  });
});
