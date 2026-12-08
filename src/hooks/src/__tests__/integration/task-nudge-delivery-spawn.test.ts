/**
 * Integration: the one task-tracking nudge per session is spent only when its text is
 * delivered, driven through the real runner.
 *
 * Converted from the Agent and prompt dispatcher cases of lib/task-nudge-delivery.test.ts, which
 * ran the dispatchers in process with every sibling hook stubbed by vi.mock. Here nothing is
 * mocked: a fresh bundle is built from this tree, and each case spawns
 * `node bin/run-hook.mjs <hook>` with a real HookInput JSON on stdin, a real temp plugin data
 * dir and a real temp project dir. The sibling hooks (agent-registry-validator, the executor
 * nudge, the budget filter, ...) run for real, so a bare agent name produces the real `ask`
 * and a qualifying prompt meets the real executor-route-nudge.
 *
 * What stays in lib/task-nudge-delivery.test.ts: the cases that need a hook interleaved between
 * two checks of one process (a lost claim, a task recorded between the checks) and the
 * prompt-budget drop. A spawned process cannot be interleaved or fed an oversized sibling.
 *
 * Each case below was shown to fail under a mutant of the gate, the dispatcher or the
 * auto-register hook (see the PR body table).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..');
const HOOKS_PKG = join(REPO_ROOT, 'src', 'hooks');
const RUN_HOOK = join(HOOKS_PKG, 'bin', 'run-hook.mjs');

const QUALIFYING = 'Fix the docs counts, add a drift gate, then rebuild the plugins and verify CI passes';
const EXPLICIT = 'Please keep a todo list for this session while we work through the release';
const TOOL_SET_HEDGE = "If TaskCreate is in this session's tool set";

let distDir = '';
const scratch: string[] = [];

interface Dirs {
  data: string;
  proj: string;
  /** A per-case home dir, so the runner never reads or writes the developer's real ~/.claude. */
  home: string;
}

function dirs(): Dirs {
  const data = mkdtempSync(join(tmpdir(), 'ork-nudge-data-'));
  const proj = mkdtempSync(join(tmpdir(), 'ork-nudge-proj-'));
  const home = mkdtempSync(join(tmpdir(), 'ork-nudge-home-'));
  scratch.push(data, proj, home);
  return { data, proj, home };
}

type Hook = Record<string, unknown>;

function run(hook: string, input: Hook, d: Dirs, sid: string | undefined): Hook {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ORK_TEST_MODE: '1',
    ORK_HOOKS_DIST_DIR: distDir,
    CLAUDE_PLUGIN_DATA: d.data,
    CLAUDE_PROJECT_DIR: d.proj,
    ORK_SESSION_IDENTITY: '0',
    // run-hook.mjs reads ~/.claude/hook-overrides.json and appends to ~/.claude/analytics/hook-timing.jsonl,
    // so an unisolated HOME makes the result depend on, and write into, the developer's own config.
    HOME: d.home,
    USERPROFILE: d.home,
  };
  delete env.CLAUDE_CONFIG_DIR;
  // An ambient effort or model in a dev shell changes the prompt budget and the title suffix.
  delete env.CLAUDE_EFFORT;
  delete env.CLAUDE_MODEL;
  if (sid) env.CLAUDE_SESSION_ID = sid;
  else delete env.CLAUDE_SESSION_ID;
  const r = spawnSync('node', [RUN_HOOK, hook], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 20_000,
    env,
  });
  expect(r.status, `${hook} exited ${r.status}: ${String(r.stderr).slice(0, 300)}`).toBe(0);
  return JSON.parse(r.stdout) as Hook;
}

const contextOf = (r: Hook): string =>
  (r.hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext ?? '';
const decisionOf = (r: Hook): string | undefined =>
  (r.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
/** Every task-nudge marker under a plugin data dir, as session ids. */
const spent = (d: Dirs): string[] =>
  walk(d.data)
    .filter((f) => f.endsWith('-task-nudge.sent'))
    .map((f) => basename(f).replace(/-task-nudge\.sent$/, ''))
    .sort();

const agentCall = (type: string, sid: string, event: 'PreToolUse' | 'PostToolUse'): Hook => ({
  hook_event_name: event,
  tool_name: 'Agent',
  session_id: sid,
  tool_input: { subagent_type: type, description: 'x' },
});
const pre = (d: Dirs, type: string, sid: string) => run('pretool/task/sync-task-dispatcher', agentCall(type, sid, 'PreToolUse'), d, sid);
const post = (d: Dirs, type: string, sid: string) => run('posttool/task/agent-task-auto-register', agentCall(type, sid, 'PostToolUse'), d, sid);
const prompt = (d: Dirs, text: string, sid: string | undefined) =>
  run('prompt/unified-dispatcher', { hook_event_name: 'UserPromptSubmit', session_id: sid ?? '', prompt: text }, d, sid);

beforeAll(() => {
  // A fresh build from this tree, never the tracked bundle (release-owned, #3578). Nothing
  // tracked is written (#4334): the build goes to a temp dir, run-hook.mjs reads it from there.
  distDir = mkdtempSync(join(tmpdir(), 'ork-hooks-dist-nudge-'));
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: HOOKS_PKG,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, ORK_HOOKS_OUT_DIR: distDir },
  });
  expect(build.status, `hooks build failed: ${String(build.stderr).slice(0, 400)}`).toBe(0);
  for (const bundle of ['pretool.mjs', 'posttool.mjs', 'prompt.mjs']) {
    expect(existsSync(join(distDir, bundle)), `the hooks build produced no ${bundle}`).toBe(true);
  }
}, 150_000);

afterAll(() => {
  for (const p of [distDir, ...scratch]) {
    if (p && existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
});

// Each case spawns 1 to 3 runners (58 to 340 ms each); a slow shared runner must not flake it.
const CASE_TIMEOUT = { timeout: 15_000 };

describe('the Agent dispatcher spends the nudge only on delivery (real runner)', CASE_TIMEOUT, () => {
  it('an ask from a later hook discards the text and leaves the nudge unspent', () => {
    const d = dirs();
    // A bare agent name makes the real agent-registry-validator ask.
    const result = pre(d, 'security-auditor', 'agent-ask');
    expect(decisionOf(result)).toBe('ask');
    expect(contextOf(result)).toBe('');
    expect(spent(d)).toEqual([]);
  });

  it('the post hook can still deliver after that undelivered pre hook', () => {
    const d = dirs();
    pre(d, 'security-auditor', 'agent-post');
    expect(contextOf(post(d, 'security-auditor', 'agent-post'))).toContain('[Auto-Task]');
    expect(spent(d)).toEqual(['agent-post']);
  });

  it('a delivered nudge is spent, so the next spawn and the post hook stay quiet', () => {
    const d = dirs();
    expect(contextOf(pre(d, 'ork:security-auditor', 'agent-spent'))).toContain('[Task Tracking]');
    expect(spent(d)).toEqual(['agent-spent']);
    expect(contextOf(pre(d, 'ork:security-auditor', 'agent-spent'))).toBe('');
    expect(contextOf(post(d, 'ork:security-auditor', 'agent-spent'))).toBe('');
  });

  it('both agent reminders are conditional on the tool being available', () => {
    const d = dirs();
    expect(contextOf(pre(d, 'ork:security-auditor', 'agent-hedge-pre'))).toContain(TOOL_SET_HEDGE);
    expect(contextOf(post(d, 'ork:security-auditor', 'agent-hedge-post'))).toContain(TOOL_SET_HEDGE);
  });

  it('one session id is spent once across both hooks, another session is not affected', () => {
    const d = dirs();
    expect(contextOf(pre(d, 'ork:security-auditor', 'agent-one'))).toContain('[Task Tracking]');
    expect(contextOf(pre(d, 'ork:security-auditor', 'agent-two'))).toContain('[Task Tracking]');
    expect(spent(d)).toEqual(['agent-one', 'agent-two']);
  });
});

describe('the prompt dispatcher spends the nudge only on delivery (real runner)', CASE_TIMEOUT, () => {
  it('a qualifying prompt delivers the nudge once and spends it', () => {
    const d = dirs();
    expect(contextOf(prompt(d, QUALIFYING, 'prompt-once'))).toContain('[task-nudge]');
    expect(spent(d)).toEqual(['prompt-once']);
    expect(contextOf(prompt(d, QUALIFYING, 'prompt-once'))).not.toContain('[task-nudge]');
  });

  // An earlier guard in the dispatcher ends the run before the gate's own session-id check, so this
  // pins the observable result (no nudge, no marker), not the gate line.
  it('a prompt with no session id gets no nudge and writes no shared marker', () => {
    const d = dirs();
    expect(contextOf(prompt(d, QUALIFYING, undefined))).not.toContain('[task-nudge]');
    expect(spent(d)).toEqual([]);
  });

  it('an explicit todo-list ask still gets an answer after the one nudge', () => {
    const d = dirs();
    expect(contextOf(prompt(d, QUALIFYING, 'prompt-explicit'))).toContain('[task-nudge]');
    expect(contextOf(prompt(d, QUALIFYING, 'prompt-explicit'))).not.toContain('[task-nudge]');
    expect(contextOf(prompt(d, EXPLICIT, 'prompt-explicit'))).toContain('[task-nudge]');
  });

  it('an unwritable marker never repeats the reminder on ordinary prompts', () => {
    const d = dirs();
    const blocker = join(d.data, 'not-a-directory');
    writeFileSync(blocker, 'x');
    const broken = { ...d, data: join(blocker, 'child') };
    expect(contextOf(prompt(broken, QUALIFYING, 'prompt-broken'))).not.toContain('[task-nudge]');
    expect(contextOf(prompt(broken, QUALIFYING, 'prompt-broken'))).not.toContain('[task-nudge]');
  });

  it('an explicit ask is still answered when the marker cannot be written', () => {
    const d = dirs();
    const blocker = join(d.data, 'not-a-directory');
    writeFileSync(blocker, 'x');
    const broken = { ...d, data: join(blocker, 'child') };
    expect(contextOf(prompt(broken, EXPLICIT, 'prompt-broken-explicit'))).toContain('[task-nudge]');
  });

  it('an explicit ask stays silent once the session has a task', () => {
    const d = dirs();
    const logDir = join(d.proj, '.claude', 'logs');
    mkdirSync(logDir, { recursive: true });
    writeFileSync(
      join(logDir, 'task-creations.jsonl'),
      `${JSON.stringify({ event: 'task_created', session_id: 'prompt-has-task' })}\n`,
    );
    expect(contextOf(prompt(d, EXPLICIT, 'prompt-has-task'))).not.toContain('[task-nudge]');
    // The same prompt in a session without a task is answered, so the silence above is the gate.
    expect(contextOf(prompt(d, EXPLICIT, 'prompt-no-task'))).toContain('[task-nudge]');
  });
});
