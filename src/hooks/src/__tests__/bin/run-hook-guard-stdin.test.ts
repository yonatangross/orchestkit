import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EGRESS_DENY_CASES } from '../fixtures/egress-deny-commands.js';
import { expectUnderMs } from '../helpers/speed-limit.js';

const runner = join(__dirname, '../../../../../tests/hooks/run-hook-with-dist.mjs');
const probe = join(__dirname, 'guard-stdin-probe.mjs');
const guard = 'pretool/guards';
const skillShell = 'PreSkillShellCommand';
const gate = 'skill/review-post-gate';
const elicitation = 'elicitation/elicitation-guard';
const bash = (command: string) => JSON.stringify({
  hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command },
});
const denied = bash(EGRESS_DENY_CASES[0].command);
const allowed = bash('echo hi');
const silent = { continue: true, suppressOutput: true };

const masker = 'posttool/secret-handler';
// Joined at run time so this file holds no secret shaped literal.
const TOKEN = ['ghp', 'a'.repeat(36)].join('_');
const result = (stdout: string) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: { stdout } });
const masked = { ...silent, hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { stdout: '[REDACTED:github-token]' } } };
const unchecked = { systemMessage: '[ork-guards] Guard did not run. This output was not checked.' };

// Build this tree's bundle to a temp dir. The tracked one is release-owned and can be older.
let distDir: string;
beforeAll(() => {
  distDir = mkdtempSync(join(tmpdir(), 'guard-dist-'));
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: join(__dirname, '../../..'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, ORK_HOOKS_OUT_DIR: distDir },
  });
  expect(build.status, build.stderr).toBe(0);
}, 150_000);
afterAll(() => { rmSync(distDir, { recursive: true, force: true }); });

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
  const args = hook === skillShell ? [runner, guard, skillShell] : instrument ? [probe, hook, delay > 0 ? 'ready' : mode] : [runner, hook];
  const child = spawn(process.execPath, args, {
    cwd: home, timeout: 8000,
    env: {
      ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: home,
      CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION: 'false', ORK_TEST_MODE: '1', ORK_HOOKS_DIST_DIR: distDir,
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
    if (mode === 'stall' || mode === 'deadline') pipe.write(input);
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
  // The runner announces the test bundle on stderr.
  return { out, stderr: stderr.replace(/^\[orchestkit\] WARNING: ORK_HOOKS_DIST_DIR .*\n/m, '') };
}

function block(hook: string, why: string) {
  const reason = expect.stringContaining(why);
  return hook === elicitation ? { continue: true, decision: 'block', reason } : {
    continue: true,
    hookSpecificOutput: { hookEventName: hook === skillShell ? 'PreSkillShellCommand' : 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  };
}

describe('injected skill commands (#5892)', () => {
  const payload = (command: string, tool = 'Bash') => JSON.stringify({
    hook_event_name: 'PreSkillShellCommand', tool_name: tool, tool_input: { command },
  });

  it('checks injected Bash commands and leaves a clean command alone', async () => {
    expect((await run(skillShell, payload(EGRESS_DENY_CASES[0].command))).out).toEqual(block(skillShell, 'Blocked remote-code-execution'));
    expect((await run(skillShell, payload('echo ok'))).out).toEqual(silent);
  });

  // Literal input for the runner. These paths, strings and here-strings do not use Bash quoting.
  it.each([
    "Get-ChildItem -Path \"C:\\\"",
    "Get-ChildItem \".\\\"",
    "Get-ChildItem -Path \".\\src\\\" -Filter *.ts",
    "Get-ChildItem \"$env:USERPROFILE\\\"",
    "Get-ChildItem \"C:\\Program Files\\\" -Directory",
    "Test-Path \"C:\\\"",
    "Test-Path \".\\src\\\"",
    "Get-ChildItem \"$PSScriptRoot\\scripts\\\"",
    "Get-ChildItem -Path \"C:\\Users\\me\\Documents\\\" -Filter *.docx",
    "Test-Path \"C:\\repo\\\"",
    "Copy-Item \"a.txt\" \"D:\\backup\\\"",
    "Copy-Item \"C:\\a\\\" \"D:\\b\\\"",
    "$p = \"$PWD\\\"; $p",
    "Write-Host \"a `\" b\"",
    "\"C:\\a\\\" + \"b\"",
    "Get-ChildItem | Where-Object { $_.Name -like \"*`\"*\" }",
    "$t = @\"\nIt's $(Get-Date)\n\"@; $t",
    "$t = @\"\nplain \"\n\"@; $t",
    "$s.Split(\"\\\")",
    "$s.TrimEnd(\"\\\")",
    "(Get-Location).Path.TrimEnd(\"\\\") + \"\\src\"",
    "$p.Replace(\"\\\", \"/\")",
    "(Resolve-Path .).Path.Replace(\"\\\",\"/\")",
    "Get-ChildItem \"C:\\Program Files\\\"",
    "Get-ChildItem -Path \"$env:USERPROFILE\\\"",
    "@'\nhello it's\n'@",
    "$s = \"a\\\"; $s",
  ])('leaves a PowerShell command to the host: %s', async command => {
    expect((await run(skillShell, payload(command, 'PowerShell'))).out).toEqual(silent);
  });

  it('requires an unambiguous PowerShell event and a command string', async () => {
    const valid = JSON.parse(payload('Get-Date', 'PowerShell'));
    for (const change of [
      { hook_event_name: undefined }, { hook_event_name: 'PreToolUse' }, { hook_event: 'PreToolUse' },
      { tool_name: undefined }, { tool_name: 'Powershell' }, { tool_name: 'pwsh' }, { toolName: 'Bash' },
      { tool_name: undefined, toolName: 'PowerShell' }, { tool_input: undefined, toolInput: valid.tool_input },
      { tool_input: [] }, { tool_input: {} }, { tool_input: { command: 1 } }, { tool_input: { command: '' } },
      { tool_input: { command: 'x'.repeat(525_000) } },
    ]) {
      expect((await run(skillShell, JSON.stringify({ ...valid, ...change }))).out).toEqual(block(skillShell, ''));
    }
  }, 30_000);

  it('denies a command needing approval without rewriting it', async () => {
    expect((await run(skillShell, payload('echo x > .env.prod'))).out).toEqual(block(skillShell, 'approval'));
  });

  it('uses the registered event even on malformed or mislabelled input', async () => {
    for (const data of ['{', '{}', denied, payload('x'.repeat(525_000)), payload('echo ok', 'Read')]) {
      expect((await run(skillShell, data)).out).toEqual(block(skillShell, ''));
    }
  });
});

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
    expect(performance.now() - start).toBeGreaterThanOrEqual(hook === elicitation ? 2750 : 5250);
  }, 12000);

  it('includes grace in the two second margin and blocks before the host timeout after a pause', async () => {
    type Group = { hooks: { args: string[]; timeout: number }[] };
    const registry: { hooks: Record<string, Group[]> } = JSON.parse(readFileSync(join(__dirname, '../../../hooks.json'), 'utf8'));
    const handlers = Object.values(registry.hooks).flatMap(groups => groups.flatMap(group => group.hooks));
    expect(handlers.find(entry => entry.args[1] === gate)?.timeout).toBe(10);
    for (const hook of [guard, gate, elicitation]) {
      const registered = handlers.filter(entry => entry.args[1] === hook);
      expect(registered.length).toBeGreaterThan(0);
      const start = performance.now();
      const { stderr, out } = await run(hook, '{', 'deadline');
      const elapsed = performance.now() - start;
      expect(out).toEqual(block(hook, 'in time'));
      const grace = Number(/stdin grace (\d+)/.exec(stderr)?.[1]);
      const deadline = Number(/stdin timer (\d+)/.exec(stderr)?.[1]) + grace;
      for (const entry of registered) {
        expect(entry.timeout * 1000 - deadline).toBeGreaterThanOrEqual(2000);
        expect(elapsed).toBeLessThan(entry.timeout * 1000);
      }
      expect(grace).toBe(250);
      expect(deadline).toBe(hook === elicitation ? 2750 : 5250);
    }
  }, 30000);
});

const standardCap = 512 * 1024;
const reviewCap = 16 * 1024 * 1024;
const inputHint = 'If the review gate is on, type /ork:review-pr --done to release it, or /clear.';
const gateHint = 'The review gate is on. Type /ork:review-pr --done to release it, or /clear.';

// Include a multibyte character so a character count cannot pass a byte boundary.
function sized(payload: object, bytes: number) {
  const raw = JSON.stringify(payload);
  return raw.replace('é', () => `é${'x'.repeat(bytes - Buffer.byteLength(raw))}`);
}

function reviewCall(tool: 'Write' | 'Bash', state: 'released' | 'armed' | 'missing', bytes: number) {
  const path = join(home, 'review.jsonl');
  const args = state === 'released' ? '--done' : '123';
  const prompt = `<command-name>/ork:review-pr</command-name>\n<command-args>${args}</command-args>`;
  const rows = [
    { type: 'user', uuid: 'u', parentUuid: null, message: { role: 'user', content: prompt } },
    { type: 'assistant', uuid: 'a', parentUuid: 'u', message: {
      role: 'assistant', content: [{ type: 'tool_use', name: tool, id: 'call', input: {} }],
    } },
  ];
  if (state !== 'missing') writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n'));
  // Keep the transcript and call ID after the large field.
  return sized({
    hook_event_name: 'PreToolUse', session_id: 'session', cwd: home, tool_name: tool,
    tool_input: tool === 'Write' ? { file_path: '/workspace/report.txt', content: 'é' } : { command: 'echo hello', description: 'é' },
    transcript_path: state === 'missing' ? undefined : path, tool_use_id: 'call',
  }, bytes);
}

describe.each(['pipe', 'file'] as const)('bounded guard input from a %s', mode => {
  it.each(['armed', 'missing'] as const)('judges a 600 KiB Write when the transcript is %s', async state => {
    const result = await run(gate, reviewCall('Write', state, 600 * 1024), mode);
    expect(result.out).toEqual(block(gate, gateHint));
    expect(result.stderr).not.toContain('truncated');
  });

  it('judges a 600 KiB Bash call during review', async () => {
    const result = await run(gate, reviewCall('Bash', 'armed', 600 * 1024), mode);
    expect(result.out).toEqual(block(gate, gateHint));
    expect(result.stderr).not.toContain('truncated');
  });

  it('refuses a long command without parsing it and judges one at the limit', async () => {
    const call = (command: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'call' });
    const start = performance.now();
    expect((await run(gate, call('ls;'.repeat(200 * 1024)), mode)).out).toEqual(block(gate, 'over 64 KiB'));
    expect(performance.now() - start).toBeLessThan(5000);
    expect((await run(gate, call(`echo ${'x'.repeat(64 * 1024 - 5)}`), mode)).out.hookSpecificOutput?.permissionDecisionReason).not.toContain('over 64 KiB');
    // Two bytes per character: far fewer characters than the limit, one byte over it.
    for (const command of [`echo ${'x'.repeat(64 * 1024 - 4)}`, `echo ${'é'.repeat(32 * 1024 - 2)}`]) {
      expect(Buffer.byteLength(command)).toBe(64 * 1024 + 1);
      expect((await run(gate, call(command), mode)).out).toEqual(block(gate, 'over 64 KiB'));
    }
  }, 15000);

  it.each([600 * 1024, reviewCap - 1, reviewCap])('honors release for a complete %i byte Write', async bytes => {
    const result = await run(gate, reviewCall('Write', 'released', bytes), mode);
    expect(result.out).toEqual(silent);
    expect(result.stderr).not.toContain('truncated');
  }, 15000);

  it('blocks above 16 MiB even after release without assuming gate state', async () => {
    const result = await run(gate, reviewCall('Write', 'released', reviewCap + 1), mode);
    expect(result.out).toEqual(block(gate, '16 MiB'));
    expect(result.out.hookSpecificOutput?.permissionDecisionReason).toContain(inputHint);
  }, 15000);

  it.each([guard, elicitation])('keeps the 512 KiB boundary for %s', async hook => {
    const payload = hook === guard
      ? { tool_name: 'Bash', tool_input: { command: 'echo hi', description: 'é' } }
      : { mcp_server_name: 'fixture', requested_schema: {}, message: 'é' };
    for (const bytes of [standardCap - 1, standardCap]) {
      expect((await run(hook, sized(payload, bytes), mode)).out).toEqual(silent);
    }
    expect((await run(hook, sized(payload, standardCap + 1), mode)).out).toEqual(block(hook, 'size limit'));
  }, 15000);
});

describe('the row of the current call is written late', () => {
  const late = async (ms: number, firstBytes = 0, extra: object = {}) => {
    const call = JSON.stringify({ ...JSON.parse(reviewCall('Write', 'released', 2048)), ...extra });
    const path = join(home, 'review.jsonl');
    const [prompt, row] = readFileSync(path, 'utf8').split('\n');
    writeFileSync(path, `${prompt}\n${row.slice(0, firstBytes)}`);
    const timer = setTimeout(() => appendFileSync(path, `${row.slice(firstBytes)}\n`), ms);
    const result = await run(gate, call);
    clearTimeout(timer);
    return result.out;
  };
  it('honors the release once the row arrives', async () => {
    expect(await late(700)).toEqual(silent);
  });
  it('waits for the rest of a partly written row', async () => {
    // All but the last byte: the call ID is there, the row does not parse.
    expect(await late(700, -1)).toEqual(silent);
  });
  it('stays on when the row never arrives', async () => {
    expect(await late(60_000)).toEqual(block(gate, gateHint));
  }, 10000);
  it('does not wait for a call of a child agent', async () => {
    const timed = async (extra: object) => {
      const start = performance.now();
      expect(await late(60_000, 0, extra)).toEqual(block(gate, gateHint));
      return performance.now() - start;
    };
    expect(await timed({}) - await timed({ agent_id: 'child' })).toBeGreaterThan(500);
  }, 10000);
});

describe.each(['pipe', 'file'] as const)('guard input from a %s', mode => {
  it.each(['', ' \n\t ', '{}', '[]', '[1]', 'null', '{"hook_event_name":"PreToolUse"}'])('blocks %j', async input => {
    expect((await run(guard, input, mode)).out).toEqual(block(guard, 'could not read'));
  });
  it('blocks a read error', async () => {
    expect((await run(guard, allowed, mode === 'pipe' ? 'pipe-error' : 'file-error')).out).toEqual(block(guard, 'could not read'));
  }, 12000);
  it('blocks a large Bash call and says that a large Write or Edit was not checked', async () => {
    const body = 'x'.repeat(700 * 1024);
    expect((await run(guard, bash(body), mode)).out).toEqual(block(guard, 'over the size limit'));
    for (const [tool_name, field] of [['Write', 'content'], ['Edit', 'new_string']]) {
      const call = JSON.stringify({ tool_name, tool_input: { [field]: body } });
      expect((await run(guard, call, mode)).out).toEqual({ systemMessage: '[ork-guards] Guard did not run. This call was not checked.' });
    }
  });
  it('masks a result whatever a retired override file says', async () => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'hook-overrides.json'), JSON.stringify({ disabled: [masker] }));
    expect((await run(masker, result(TOKEN), mode)).out).toEqual(masked);
  });
  it('says so when a result is empty, unreadable or too large, and never quotes it', async () => {
    for (const input of ['', '{}', `{"tool_response": ${TOKEN}`, result(`${TOKEN} ${'a '.repeat(300_000)}`)]) {
      const r = await run(masker, input, mode);
      expect(r.out).toEqual(unchecked);
      expect(r.stderr).not.toContain(TOKEN);
    }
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

// The masker used to give the input 100ms and then report a clean result it had not read.
it('masks a result that arrives late, in one piece or in two', async () => {
  expect((await run(masker, result(TOKEN), 'pipe', 400)).out).toEqual(masked);
  expect((await run(masker, result(TOKEN), 'split', 400)).out).toEqual(masked);
});

it('says so when the rest of a result never arrives, inside the 5 s hook timeout', async () => {
  const start = performance.now();
  expect((await run(masker, result(TOKEN).slice(0, -5), 'stall')).out).toEqual(unchecked);
  expectUnderMs(performance.now() - start, 4800);
});

it('says so when a prompt is too large to look for a review start', async () => {
  const prompt = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: `/ork:review-pr 1 ${'a '.repeat(300_000)}` });
  expect((await run('skill/review-session', prompt)).out).toEqual({ systemMessage: '[ork-guards] Guard did not run. This call was not checked.' });
});

it.each(['--token \\" ', 'eyJaaaaaaaaaaa-'])('declines a form with a 400 KB field name in time: %s', async unit => {
  const name = `token ${unit.repeat(Math.ceil(390_000 / unit.length))}\\\n`;
  const start = performance.now();
  const { out } = await run(elicitation, JSON.stringify({ hook_event_name: 'Elicitation', mcp_server_name: 'x', requested_schema: { properties: { [name]: {} } } }));
  expect(out).toMatchObject({ decision: 'block' });
  expectUnderMs(performance.now() - start, 2500);
});
