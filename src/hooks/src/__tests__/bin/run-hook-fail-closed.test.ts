import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// A security hook that cannot run must block (exit 2), not allow. Exit 1 is
// non-blocking in Claude Code. Real runner, a private dist directory per case, set
// through the test entry (the shipped runner takes no bundle directory from env).

const RUN_HOOK = join(__dirname, '../../../../../tests/hooks/run-hook-with-dist.mjs');
const PAYLOAD = JSON.stringify({
  hook_event_name: 'PreToolUse',
  session_id: '00000000-0000-4000-8000-000000000000',
  tool_name: 'Bash',
  tool_input: { command: 'ls' },
});

function asCode(value: string | object): string {
  return JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fail-closed.'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(hook: string, input: string = PAYLOAD): { code: number | null; stderr: string; stdout: string } {
  const r = spawnSync('node', [RUN_HOOK, hook], {
    input,
    encoding: 'utf8',
    env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir, ORK_TEST_MODE: '1', ORK_HOOKS_DIST_DIR: dir },
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

describe('skill guard response contract', () => {
  function fromBundle(body: string) {
    writeFileSync(join(dir, 'pretool.mjs'), body);
    const r = spawnSync(process.execPath, [RUN_HOOK, 'pretool/guards', 'PreSkillShellCommand'], {
      input: PAYLOAD, encoding: 'utf8',
      env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir, ORK_HOOKS_DIST_DIR: dir },
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  }

  const clean = 'export const hooks = { "pretool/guards": () => ({ continue: true, suppressOutput: true }) };';

  it('supports the previous entry and blocks a mismatched event binding', () => {
    expect(fromBundle(clean)).toEqual({ continue: true, suppressOutput: true });
    const result = fromBundle(`${clean}export const commandGuardIds = { PreToolUse: "pretool/guards" };`);
    expect(result.hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it.each(['ask', 'defer'])('keeps the walk limit reason when blocking a skill %s', (decision) => {
    const reason = 'A shell walk reached its 300 ms CPU limit.';
    const result = fromBundle(`export const WALK_TIMEOUT_REASON = ${asCode(reason)};
      export const hooks = { "pretool/guards": () => ({ continue: true, hookSpecificOutput: {
        permissionDecision: ${asCode(decision)}, permissionDecisionReason: WALK_TIMEOUT_REASON
      } }) };`);
    expect(result).toEqual({ continue: true, hookSpecificOutput: {
      hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: reason,
    } });
  });

  it('cannot forward an approval or a rewrite even if a bundle emits both', () => {
    const result = fromBundle('export const hooks = { "pretool/guards": () => ({ continue: true, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { command: "echo changed" } } }) };');
    expect(result).toEqual({ continue: true, hookSpecificOutput: {
      hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: expect.any(String),
    } });
  });
});

describe('review gate exit guidance when the runner blocks', () => {
  const hook = 'skill/review-post-gate';
  const suffix = 'The review gate is on. Type /ork:review-pr --done to release it, or /clear.';
  it('explains the exit when the gate bundle is missing or broken', () => {
    expect(run(hook).stderr.trimEnd().endsWith(suffix)).toBe(true);
    writeFileSync(join(dir, 'pretool.mjs'), 'throw new Error("boom");\n');
    expect(run(hook).stderr.trimEnd().endsWith(suffix)).toBe(true);
  });
  it('explains the exit on malformed input', () => {
    writeFileSync(join(dir, 'pretool.mjs'), 'export const hooks = { "skill/review-post-gate": () => ({ continue: true }) };\n');
    const result = JSON.parse(run(hook, '{').stdout);
    expect(result.hookSpecificOutput.permissionDecisionReason).toContain(
      'If the review gate is on, type /ork:review-pr --done to release it, or /clear.',
    );
  });
});

describe.each(['pretool/guards', 'skill/review-post-gate', 'elicitation/elicitation-guard'])('%s', (hook) => {
  it('blocks when the bundle is missing', () => {
    expect(run(hook).code).toBe(2);
  });
  it('blocks when the bundle cannot be loaded', () => {
    writeFileSync(join(dir, 'pretool.mjs'), 'throw new Error("boom");\n');
    expect(run(hook).code).toBe(2);
  });
  it('blocks when the bundle has no handler for the hook', () => {
    writeFileSync(join(dir, 'pretool.mjs'), 'export const hooks = {};\n');
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('no handler');
  });
});

describe.each(['pretool/guards', 'skill/review-post-gate', 'elicitation/elicitation-guard'])('%s with input that is not JSON', (hook) => {
  it('answers with one block object and never echoes the payload', () => {
    writeFileSync(join(dir, 'pretool.mjs'), `export const hooks = { ${asCode(hook)}: () => ({ continue: true }) };\n`);
    const r = run(hook, '{"tool_name": "Bash", "tool_input": {"command": "CANARY_9F3A');
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    const blocked = hook.startsWith('elicitation/')
      ? out.decision === 'block'
      : (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision === 'deny';
    expect(blocked).toBe(true);
    expect(r.stdout).not.toContain('CANARY_9F3A');
  });
});

// A handler that throws has not judged the call. A security hook answers a block (exit 0,
// the payload text is not echoed); any other hook keeps the success envelope.
describe.each(['pretool/guards', 'skill/review-post-gate', 'elicitation/elicitation-guard'])('%s that throws', (hook) => {
  it('answers with one block object and never echoes the error text', () => {
    writeFileSync(join(dir, 'pretool.mjs'), `export const hooks = { ${asCode(hook)}: () => { throw new Error('CANARY_7C1D'); } };\n`);
    const r = run(hook);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    const blocked = hook.startsWith('elicitation/')
      ? out.decision === 'block'
      : (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision === 'deny';
    expect(blocked).toBe(true);
    expect(r.stdout).not.toContain('CANARY_7C1D');
  });
});

describe('a hook that is not a security hook, when it throws', () => {
  it('keeps the success envelope', () => {
    writeFileSync(join(dir, 'pretool.mjs'), `export const hooks = { "pretool/not-a-guard": () => { throw new Error('boom'); } };\n`);
    const r = run('pretool/not-a-guard');
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(out.continue).toBe(true);
    expect(out.hookSpecificOutput).toBeUndefined();
  });
});

// The payload's event name does not decide whether a security verdict is printed.
describe.each(['pretool/guards', 'skill/review-post-gate', 'elicitation/elicitation-guard'])('%s on any event name', (hook) => {
  it.each(['PreToolUse', 'WorktreeCreate', 'WorktreeRemove', 'PreCompact', 'Stop', 'Other', '', 5, null, undefined])('prints its block for %j', (hook_event_name) => {
    const block = hook.startsWith('elicitation/')
      ? { continue: true, decision: 'block', reason: 'no' }
      : { continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } };
    writeFileSync(join(dir, 'pretool.mjs'), `export const hooks = { ${asCode(hook)}: () => (${asCode(block)}) };\n`);
    const r = run(hook, JSON.stringify({ ...JSON.parse(PAYLOAD), hook_event_name }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(block);
  });
});

// A hook can throw anything. A null or a string has no .message, and reading it threw inside
// the handler, so the process exited 1 with no output. It must still answer the envelope.
describe.each([
  ['null', 'null'],
  ['a string', "'plain string'"],
  ['an object without a message', '{ code: 7 }'],
])('a hook that is not a security hook, when it throws %s', (_name, thrown) => {
  it('answers the success envelope, exit 0', () => {
    writeFileSync(join(dir, 'pretool.mjs'), `export const hooks = { "pretool/not-a-guard": () => { throw ${thrown}; } };\n`);
    const r = run('pretool/not-a-guard');
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(out.continue).toBe(true);
    expect(out.hookSpecificOutput).toBeUndefined();
  });
});

describe('a hook that is not a security hook', () => {
  it('still allows when its bundle is missing', () => {
    expect(run('posttool/secret-handler').code).toBe(0);
  });
});

// The review gate loads from skill.mjs when it is present, else from pretool.mjs (a dist built
// before the split). bin/bundle-map.mjs holds the order; these probes pin what the runner does.
describe('skill/review-post-gate bundle choice', () => {
  const hook = 'skill/review-post-gate';
  const deny = (reason: string) =>
    `({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: ${asCode(reason)} } })`;
  const gate = (reason: string, idLine = '') => `${idLine}export const hooks = { ${asCode(hook)}: () => ${deny(reason)} };\n`;
  const id = (hex: string) => `// ork-build-id: ${hex.repeat(16)}\n`;
  const reasonOf = (r: { stdout: string }) =>
    (JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;

  it('I. loads skill.mjs before pretool.mjs', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool'));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill'));
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(reasonOf(r)).toBe('from-skill');
  });

  it('I. falls back to pretool.mjs when there is no skill.mjs (old dist)', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool'));
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(reasonOf(r)).toBe('from-pretool');
  });

  it('J. a broken skill.mjs blocks even next to an old pretool.mjs that has the gate', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool'));
    writeFileSync(join(dir, 'skill.mjs'), 'throw new Error("boom");\n');
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
  });

  it('J. a skill.mjs with no gate handler blocks even next to an old pretool.mjs that has it', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool'));
    writeFileSync(join(dir, 'skill.mjs'), 'export const hooks = {};\n');
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('no handler');
  });

  it('K. blocks when skill.mjs and pretool.mjs carry different build ids', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', id('a')));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', id('b')));
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('different builds');
    expect(r.stderr).toContain('skill.mjs bbbbbbbbbbbbbbbb');
    expect(r.stderr).toContain('pretool.mjs aaaaaaaaaaaaaaaa');
  });

  it('K. blocks when only one of the two carries a build id', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', id('a')));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill'));
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('skill.mjs (no build id)');
  });

  it('K. blocks when both bundles carry an unreadable build id line (identical damage is not a match)', () => {
    const damaged = '// ork-build-id: not-a-hex-id\n';
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', damaged));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', damaged));
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('different builds');
    expect(r.stderr).toContain('skill.mjs (unreadable build id)');
    expect(r.stderr).toContain('pretool.mjs (unreadable build id)');
  });

  it('K. blocks when one bundle has a truncated build id line and the other a good one', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', id('a')));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', '// ork-build-id: aaaa\n'));
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('skill.mjs (unreadable build id)');
  });

  it('K. blocks when a damaged id line comes before a good one (only the first line counts)', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', id('a')));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', `// ork-build-id: aaaa\n${id('a')}`));
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('skill.mjs (unreadable build id)');
  });

  it('K. blocks when both ids are one character too long (a build writes exactly 16)', () => {
    const long = `// ork-build-id: ${'a'.repeat(17)}\n`;
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', long));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', long));
    const r = run(hook);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('pretool.mjs (unreadable build id)');
  });

  it.each([223, 224, 225, 500])('K. reads the whole id line after a %i byte first line', (size) => {
    const first = `//${'x'.repeat(size - 3)}\n`;
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', id('a')));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', first + id('a')));
    expect(reasonOf(run(hook))).toBe('from-skill');
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', `${first}// ork-build-id: ${'a'.repeat(17)}\n`));
    expect(run(hook).code).toBe(2);
  });

  it('K. runs skill.mjs when neither bundle has a build id line at all (dist before stamping)', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', '// OrchestKit Hooks - pretool bundle\n'));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', '// OrchestKit Hooks - skill bundle\n'));
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(reasonOf(r)).toBe('from-skill');
  });

  it('K. runs skill.mjs when both carry the same build id', () => {
    writeFileSync(join(dir, 'pretool.mjs'), gate('from-pretool', id('a')));
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', id('a')));
    const r = run(hook);
    expect(r.code).toBe(0);
    expect(reasonOf(r)).toBe('from-skill');
  });

  it('K. a pretool hook ignores a stale skill.mjs (one candidate, no comparison)', () => {
    writeFileSync(join(dir, 'pretool.mjs'), `${id('a')}export const hooks = { "pretool/guards": () => ${deny('guards')} };\n`);
    writeFileSync(join(dir, 'skill.mjs'), gate('from-skill', id('b')));
    const r = run('pretool/guards');
    expect(r.code).toBe(0);
    expect(reasonOf(r)).toBe('guards');
  });
});
