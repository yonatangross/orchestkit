import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EGRESS_DENY_CASES } from '../fixtures/egress-deny-commands.js';

const runner = join(__dirname, '../../../bin/run-hook.mjs');
const probe = join(__dirname, 'guard-stdin-probe.mjs');
const guard = 'pretool/guards';
const gate = 'skill/review-post-gate';
const elicitation = 'elicitation/elicitation-guard';
const bash = (command: string) => JSON.stringify({
  hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command },
});
const denied = bash(EGRESS_DENY_CASES[0].command);
const allowed = bash('echo hi');
const silent = { continue: true, suppressOutput: true };

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'guard-input-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

type Mode = 'pipe' | 'file' | 'closed' | 'stall' | 'split' | 'file-error' | 'pipe-error' | 'deadline';

async function run(hook: string, input: string, mode: Mode = 'pipe', delay = 0) {
  const file = join(home, 'input.json');
  const fromFile = mode === 'file' || mode === 'file-error';
  if (fromFile) writeFileSync(file, input);
  const fd = fromFile ? openSync(file, 'r') : undefined;
  const instrument = mode === 'deadline' || mode.endsWith('-error') || delay > 0;
  const args = instrument ? [probe, hook, delay > 0 ? 'ready' : mode] : [runner, hook];
  const child = spawn(process.execPath, args, {
    cwd: home, timeout: 8000,
    env: {
      ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: home,
      CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION: 'false',
    },
    stdio: [fd ?? (mode === 'closed' ? 'ignore' : 'pipe'), 'pipe', 'pipe'],
  });
  if (fd !== undefined) closeSync(fd);
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', chunk => { stdout += chunk; });
  const pipe = child.stdin;
  let timer: ReturnType<typeof setTimeout> | undefined;
  child.stderr?.on('data', chunk => {
    stderr += chunk;
    if (pipe && delay > 0 && !timer && stderr.includes('stdin ready\n')) {
      if (mode === 'split') pipe.write(input.slice(0, 1));
      timer = setTimeout(() => pipe.end(mode === 'split' ? input.slice(1) : input), delay);
    }
  });
  if (pipe) {
    pipe.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE' && err.code !== 'ECONNRESET') throw err;
    });
    if (mode === 'stall') pipe.write(input);
    else if (mode !== 'pipe-error' && delay === 0) pipe.end(input);
  }
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  clearTimeout(timer);
  expect(code, stderr).toBe(0);
  // Parse the entire stream to reject duplicate envelopes.
  const out: { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } } = JSON.parse(stdout);
  return { out, stderr };
}

function block(hook: string, why: string) {
  const reason = expect.stringContaining(why);
  return hook === elicitation ? { continue: true, decision: 'block', reason } : {
    continue: true,
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  };
}

describe('a security hook waits for complete stdin', () => {
  const delays = [0, 50, 300, 1000];
  it.each(delays)('returns the actual denial with first byte at %i ms', async delay => {
    const deny = await run(guard, denied, 'pipe', delay);
    expect(deny.out.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(deny.out.hookSpecificOutput?.permissionDecisionReason).toContain('Blocked remote-code-execution pattern');
  });
  it.each(delays)('judges a harmless command with first byte at %i ms', async delay => {
    const pass = await run(guard, allowed, 'pipe', delay);
    expect(pass.out).toEqual(silent);
    expect(pass.stderr).not.toMatch(/EMPTY payload|BLOCKED: security hook/);
  });

  it('waits for the rest of a split payload', async () => {
    expect((await run(guard, allowed, 'split', 300)).out).toEqual(silent);
  });

  it.each([guard, gate, elicitation])('%s blocks a stalled first chunk without waiting for EOF', async hook => {
    const start = performance.now();
    const result = await run(hook, '{"hook_event_name":', 'stall');
    expect(result.out).toEqual(block(hook, 'in time'));
    expect(performance.now() - start).toBeGreaterThanOrEqual(hook === elicitation ? 2500 : 5000);
  }, 12000);

  it('reserves at least two seconds before each registered host timeout', async () => {
    type Group = { hooks: { args: string[]; timeout: number }[] };
    const registry: { hooks: Record<string, Group[]> } = JSON.parse(readFileSync(join(__dirname, '../../../hooks.json'), 'utf8'));
    const handlers = Object.values(registry.hooks).flatMap(groups => groups.flatMap(group => group.hooks));
    for (const hook of [guard, elicitation]) {
      const registered = handlers.filter(entry => entry.args[1] === hook);
      expect(registered.length).toBeGreaterThan(0);
      const { stderr } = await run(hook, hook === guard ? allowed : '{"requested_schema":{}}', 'deadline');
      const deadline = Number(/stdin timer (\d+)/.exec(stderr)?.[1]);
      for (const entry of registered) expect(entry.timeout * 1000 - deadline).toBeGreaterThanOrEqual(2000);
      expect(deadline).toBe(hook === guard ? 5000 : 2500);
    }
  });
});

describe.each(['pipe', 'file'] as const)('guard input from a %s', mode => {
  it.each(['', ' \n\t ', '{}', '[]', '[1]', 'null', '{"hook_event_name":"PreToolUse"}'])('blocks %j', async input => {
    expect((await run(guard, input, mode)).out).toEqual(block(guard, 'could not read'));
  });
  it('blocks a read error', async () => {
    expect((await run(guard, allowed, mode === 'pipe' ? 'pipe-error' : 'file-error')).out).toEqual(block(guard, 'could not read'));
  }, 12000);
  it('keeps the size limit for Bash and the large Write exception', async () => {
    const body = 'x'.repeat(700 * 1024);
    expect((await run(guard, bash(body), mode)).out).toEqual(block(guard, 'over the size limit'));
    const write = JSON.stringify({ tool_name: 'Write', tool_input: { content: body } });
    expect((await run(guard, write, mode)).out).toEqual(silent);
  });
  it('keeps an overridden hook silent', async () => {
    const hook = 'posttool/secret-handler';
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'hook-overrides.json'), JSON.stringify({ disabled: [hook] }));
    expect(await run(hook, '', mode)).toEqual({ out: silent, stderr: '' });
  });
});

it.each([guard, gate, elicitation])('%s blocks closed stdin and empty objects', async hook => {
  expect((await run(hook, '', 'closed')).out).toEqual(block(hook, 'could not read'));
  expect((await run(hook, '{}')).out).toEqual(block(hook, 'could not read'));
});

it('accepts a real elicitation without a tool name', async () => {
  const form = JSON.stringify({ hook_event_name: 'Elicitation', mcp_server_name: 'fixture', requested_schema: { properties: { color: {} } } });
  expect((await run(elicitation, form)).out).toEqual(silent);
});

it('the disabled MCP transform exits without reading stdin', async () => {
  expect(await run('posttool/mcp-output-transform', '', 'stall')).toEqual({ out: silent, stderr: '' });
});
