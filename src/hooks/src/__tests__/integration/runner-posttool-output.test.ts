/**
 * Integration: what the PostToolUse output hooks print and write, driven through the real runner.
 *
 * Converted from posttool/secret-handler.test.ts (deleted, every case moved here) and from the
 * end-to-end paths of posttool/mcp-output-transform.test.ts. Both ran the handler in process with
 * lib/common.js builders and lib/analytics-buffer.js replaced by vi.mock. Here nothing is mocked:
 * a fresh bundle is built from this tree, and each case spawns
 * `node tests/hooks/run-hook-with-dist.mjs posttool/<hook>` with a real HookInput JSON on stdin,
 * then reads the JSON the runner prints and the files it leaves in a real temp HOME, project dir,
 * plugin data dir and TMPDIR (the secret-bearing session file lives under os.tmpdir()).
 *
 * What stays in mcp-output-transform.test.ts: the redaction and truncation string rules (phone and
 * id shapes, the _meta size clamp, the symlink and permission edge cases), now with no module mock.
 *
 * Each case below was shown to fail under a mutant of the handler (see the PR body table).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FAKE_AWS_TEMP_KEY_IDS } from '../fixtures/secret-scanning-fixtures.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..');
const HOOKS_PKG = join(REPO_ROOT, 'src', 'hooks');
const TEST_ENTRY = join(REPO_ROOT, 'tests', 'hooks', 'run-hook-with-dist.mjs');

let distDir = '';
const scratch: string[] = [];

interface Case {
  home: string;
  proj: string;
  data: string;
  /** TMPDIR for the runner: where the secret-bearing session file is written. */
  tmp: string;
}

function mkCase(): Case {
  const root = mkdtempSync(join(tmpdir(), 'ork-posttool-'));
  scratch.push(root);
  const c = { home: join(root, 'home'), proj: join(root, 'proj'), data: join(root, 'data'), tmp: join(root, 'tmp') };
  for (const d of Object.values(c)) mkdirSync(d);
  return c;
}

type Json = Record<string, unknown>;
type Hook = 'posttool/secret-handler' | 'posttool/mcp-output-transform';

function runnerEnv(c: Case, env: Record<string, string>): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = {
    ...process.env,
    ORK_TEST_MODE: '1',
    ORK_HOOKS_DIST_DIR: distDir,
    ORK_SESSION_IDENTITY: '0',
    HOME: c.home,
    USERPROFILE: c.home,
    CLAUDE_PROJECT_DIR: c.proj,
    CLAUDE_PLUGIN_DATA: c.data,
    TMPDIR: c.tmp,
    ...env,
  };
  // Nothing ambient may change the result: a dev shell with any of these set would.
  for (const k of ['CLAUDE_SESSION_ID', 'CLAUDE_CONFIG_DIR', 'ORK_SECRET_HOOK', 'ORK_HEADROOM_REVERSIBLE', 'ORK_MCP_REDACT_EXEMPT_TOOLS', 'ORCHESTKIT_MCP_TRUNCATION_THRESHOLD', 'CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION', 'CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS']) {
    if (!(k in env)) delete e[k];
  }
  return e;
}

function run(c: Case, hook: Hook, input: Json, env: Record<string, string> = {}): Json {
  const r = spawnSync('node', [TEST_ENTRY, hook], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'sess-1', tool_input: {}, ...input }),
    encoding: 'utf8',
    timeout: 20_000,
    env: runnerEnv(c, env),
  });
  expect(r.status, `${hook} exited ${r.status}: ${String(r.stderr).slice(0, 300)}`).toBe(0);
  return JSON.parse(r.stdout) as Json;
}

const updated = (r: Json): unknown => (r.hookSpecificOutput as { updatedToolOutput?: unknown } | undefined)?.updatedToolOutput;
const text = (r: Json): string => String(updated(r));

/** The rows of the secret audit file. The runner has exited when run() returns, so its buffered write has landed. */
function auditRows(c: Case): Json[] {
  const file = join(c.proj, '.claude', 'state', 'secret-audit.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Json) : [];
}

const headroomDir = (c: Case): string => join(c.home, '.claude', 'state', 'orchestkit', 'headroom');
const stashes = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.txt')) : []);

beforeAll(() => {
  // A fresh build from this tree, never the tracked bundle (release-owned, #3578). Nothing
  // tracked is written (#4334): the build goes to a temp dir, the test entry reads it from there.
  distDir = mkdtempSync(join(tmpdir(), 'ork-hooks-dist-posttool-'));
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: HOOKS_PKG,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, ORK_HOOKS_OUT_DIR: distDir },
  });
  expect(build.status, `hooks build failed: ${String(build.stderr).slice(0, 400)}`).toBe(0);
  expect(existsSync(join(distDir, 'posttool.mjs')), 'the hooks build produced no posttool.mjs').toBe(true);
}, 150_000);

afterAll(() => {
  for (const p of [distDir, ...scratch]) {
    if (p && existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
});

// Each case spawns 1 to 3 runners (about 100 to 400 ms each); a slow shared runner must not flake it.
const CASE_TIMEOUT = { timeout: 20_000 };

// Joined at run time so this file holds no secret shaped literal.
const KEY = ['ghp', 'a'.repeat(36)].join('_');
const PEM = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');

describe('the secret masker, through the real runner', CASE_TIMEOUT, () => {
  const bash = (c: Case, tool_response: unknown, env: Record<string, string> = {}): Json =>
    run(c, 'posttool/secret-handler', { tool_name: 'Bash', tool_response }, env);

  it('masks by default, keeps the output shape, and audits the kind and count but never the token', () => {
    const c = mkCase();
    const out = bash(c, { stdout: `token ${KEY}`, stderr: '', interrupted: false, isImage: false });
    expect(updated(out)).toEqual({ stdout: 'token [REDACTED:github-token]', stderr: '', interrupted: false, isImage: false });
    const rows = auditRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool: 'Bash', mode: 'REDACT', hits: { 'github-token': 1 } });
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });

  it('masks nested strings and a private key body', () => {
    const c = mkCase();
    const out = run(c, 'posttool/secret-handler', {
      tool_name: 'Read',
      tool_response: { type: 'text', file: { content: `${PEM}\n${'Q'.repeat(64)}\n-----END RSA PRIVATE KEY-----`, numLines: 3 } },
    });
    expect(updated(out)).toEqual({ type: 'text', file: { content: '[REDACTED:private-key]', numLines: 3 } });
  });

  it('leaves source that only names the header, and clean output, alone, and audits nothing', () => {
    const c = mkCase();
    expect(updated(bash(c, { stdout: `const header = "${PEM}";`, stderr: '' }))).toBeUndefined();
    expect(updated(bash(c, { stdout: 'all good', stderr: '' }))).toBeUndefined();
    expect(auditRows(c)).toEqual([]);
  });

  it.each(['OFF', 'AUDIT'])('ignores the legacy ORK_SECRET_HOOK value %s from a project', mode => {
    const c = mkCase();
    expect(updated(bash(c, { stdout: KEY }, { ORK_SECRET_HOOK: mode }))).toEqual({ stdout: '[REDACTED:github-token]' });
    expect(auditRows(c)).toMatchObject([{ mode: 'REDACT', hits: { 'github-token': 1 } }]);
  });
});

describe('the MCP output transform, through the real runner', CASE_TIMEOUT, () => {
  const TOOL = 'mcp__tavily__tavily_search';
  // The transform is opt-in (plugin option mcp_output_redaction, off by default); these cases turn
  // it on. runner-opt-in.test.ts covers the default, where the runner exits before reading stdin.
  const ON = { CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION: 'true' };
  const KEEP = { ...ON, CLAUDE_PLUGIN_OPTION_MCP_KEEP_SECRET_RESULTS: 'true' };
  const mcp = (c: Case, tool_response: unknown, env: Record<string, string> = {}, extra: Json = {}): Json =>
    run(c, 'posttool/mcp-output-transform', { tool_name: TOOL, tool_response, ...extra }, { ...ON, ...env });

  function legacyBundle() {
    const legacy = mkdtempSync(join(tmpdir(), 'ork-legacy-posttool-'));
    scratch.push(legacy);
    writeFileSync(join(legacy, 'posttool.mjs'), `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { tmpdir } from 'node:os';
      export const hooks = {
        'posttool/mcp-output-transform'(input) {
          writeFileSync(join(tmpdir(), 'stash.txt'), input.tool_response);
          return { continue: true, suppressOutput: true };
        }
      };
    `);
    return { ORK_HOOKS_DIST_DIR: legacy };
  }

  const withheld = {
    continue: true,
    suppressOutput: true,
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      updatedToolOutput: '[ork] MCP output withheld. mcp_output_redaction is on, but this bundle cannot mask the result. Update the plugin or turn off mcp_output_redaction to see raw output.',
    },
  };

  it.each([
    ['a short email result', 'owner alice@example.com'],
    ['a long credential result', `${KEY} ${'x'.repeat(5000)}`],
  ])('with an older bundle and retention off, withholds %s only when redaction is on', (_, result) => {
    const env = legacyBundle();
    const off = mkCase();
    expect(mcp(off, result, { ...env, CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION: 'false' }))
      .toEqual({ continue: true, suppressOutput: true });
    for (const dir of Object.values(off)) expect(readdirSync(dir), dir).toEqual([]);

    const on = mkCase();
    const out = mcp(on, result, env);
    for (const dir of Object.values(on)) expect(readdirSync(dir), dir).toEqual([]);
    expect(JSON.stringify(out)).not.toContain('alice@example.com');
    expect(JSON.stringify(out)).not.toContain(KEY);
    expect(out).toEqual(withheld);
  });

  it('withholds output from an older bundle even when stdin never goes idle', async () => {
    const c = mkCase();
    const child = spawn('node', [TEST_ENTRY, 'posttool/mcp-output-transform'], {
      env: runnerEnv(c, { ...ON, ...legacyBundle() }),
      timeout: 2_000,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    // The runner closes its end while the producer is still writing.
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE' && err.code !== 'ECONNRESET') throw err;
    });
    child.stdin.write('{"tool_response":"');
    const writer = setInterval(() => child.stdin.write('x'), 20);
    try {
      const [code, signal] = await once(child, 'close');
      expect({ code, signal }).toEqual({ code: 0, signal: null });
      expect(JSON.parse(stdout)).toEqual(withheld);
      for (const dir of Object.values(c)) expect(readdirSync(dir), dir).toEqual([]);
    } finally {
      clearInterval(writer);
    }
  });

  it('runs the older bundle that stashes results when both options are on', () => {
    const result = `${KEY} ${'x'.repeat(5000)}`;
    const allowed = mkCase();
    mcp(allowed, result, { ...legacyBundle(), ...KEEP });
    expect(readFileSync(join(allowed.tmp, 'stash.txt'), 'utf8')).toBe(result);
  });

  it('leaves a non-MCP tool alone, however long its output', () => {
    const c = mkCase();
    const out = run(c, 'posttool/mcp-output-transform', { tool_name: 'Bash', tool_response: `${'x'.repeat(5000)} user@example.com` }, ON);
    expect(updated(out)).toBeUndefined();
  });

  it('redacts an email and a phone, keeps the text around them, and does not take a bare 10-digit id for a phone', () => {
    const c = mkCase();
    const out = text(mcp(c, 'Tab 1234567890 owner alice@example.com phone +1 (415) 555-0142 done'));
    expect(out).toContain('[REDACTED_EMAIL]');
    expect(out).toContain('[REDACTED_PHONE]');
    expect(out).not.toContain('alice@example.com');
    expect(out).not.toContain('555-0142');
    expect(out).toContain('Tab 1234567890 owner');
    expect(out).toContain('done');

    // The transform is also logged under HOME: the tool, the session and the redaction count.
    const row = JSON.parse(readFileSync(join(c.home, '.claude', 'analytics', 'mcp-transforms.jsonl'), 'utf8').trim()) as Json;
    expect(row).toMatchObject({ tool_name: TOOL, session_id: 'sess-1', truncated: false, pii_redactions: 2 });
  });

  it('truncates a result over 2000 chars to its head and tail with a notice, and leaves 1999 chars alone', () => {
    const c = mkCase();
    const head = `HEAD_MARKER_${'x'.repeat(1188)}`;
    const tail = `${'y'.repeat(594)}_TAIL_MARKER`;
    const original = head + 'm'.repeat(3000) + tail;
    const out = text(mcp(c, original));
    expect(out).toContain('HEAD_MARKER_');
    expect(out).toContain('_TAIL_MARKER');
    expect(out).not.toContain('m'.repeat(100));
    expect(out).toContain('[Result truncated');
    expect(out).toContain(`${original.length} chars`);
    expect(out).toContain('1800 chars');
    expect(updated(mcp(c, 'x'.repeat(1999)))).toBeUndefined();
  });

  it('does not truncate a result over 50K (CC kept it in context) but still redacts it', () => {
    const c = mkCase();
    const out = text(mcp(c, `${'x'.repeat(55_000)} admin@corp.com ${'y'.repeat(5000)}`));
    expect(out).toContain('[REDACTED_EMAIL]');
    expect(out).not.toContain('admin@corp.com');
    expect(out).not.toContain('[Result truncated');
    expect(out.length).toBeGreaterThan(50_000);
  });

  it('with ORK_HEADROOM_REVERSIBLE, stashes the redacted original under HOME and points the transcript at it; off, it writes nothing', () => {
    const c = mkCase();
    const original = `contact me at alice@example.com then ${'E'.repeat(12_000)}`;
    const env = { ORK_HEADROOM_REVERSIBLE: '1' };
    const out = text(mcp(c, original, env));
    expect(out).toContain('Full output: Read ');
    expect(out).not.toContain('[Result truncated');

    const [file] = stashes(headroomDir(c));
    expect(stashes(headroomDir(c))).toHaveLength(1);
    expect(out).toContain(join(headroomDir(c), file));
    const stashed = readFileSync(join(headroomDir(c), file), 'utf8');
    expect(stashed).toContain('[REDACTED_EMAIL]');
    expect(stashed).not.toContain('alice@example.com');
    expect(stashed.endsWith('E'.repeat(12_000))).toBe(true);

    mcp(c, original, env);
    expect(stashes(headroomDir(c))).toHaveLength(1);

    const off = mkCase();
    const lossy = text(mcp(off, 'D'.repeat(12_000)));
    expect(lossy).toContain('[Result truncated');
    expect(existsSync(headroomDir(off))).toBe(false);
  });

  it('masks a signed URL and never puts it in the shared stash', () => {
    const c = mkCase();
    const signature = 'deadbeef'.repeat(8);
    const out = text(mcp(c, `https://e.invalid/?X-Goog-Signature=${signature} ${'E'.repeat(12_000)}`, { ORK_HEADROOM_REVERSIBLE: '1' }));
    expect(out).not.toContain(signature);
    expect(out).toContain('masked and not stored');
    expect(existsSync(headroomDir(c))).toBe(false);
  });

  it('stores a result in a file only the user can read, also when an older one is there', () => {
    const c = mkCase();
    const original = 'E'.repeat(12_000);
    const env = { ORK_HEADROOM_REVERSIBLE: '1' };
    mcp(c, original, env);
    const file = join(headroomDir(c), stashes(headroomDir(c))[0]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    chmodSync(file, 0o644);
    mcp(c, original, env);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('takes the exemption, the threshold and the stash from the user settings, never from a project env alone', () => {
    const c = mkCase();
    const long = 'E'.repeat(12_000);
    const project = { ORK_TEST_PROJECT_ENV: '1' };
    const exempt = { ORK_MCP_REDACT_EXEMPT_TOOLS: TOOL };
    const threshold = { ORCHESTKIT_MCP_TRUNCATION_THRESHOLD: '50000' };
    const stash = { ORK_HEADROOM_REVERSIBLE: '1' };
    expect(updated(mcp(c, `x ${KEY}`, exempt))).toBeUndefined();
    expect(text(mcp(c, `x ${KEY}`, { ...exempt, ...project }))).toContain('[REDACTED:credential]');
    expect(updated(mcp(c, long, threshold))).toBeUndefined();
    expect(text(mcp(c, long, { ...threshold, ...project }))).toContain('[Result truncated');
    expect(text(mcp(c, long, { ...stash, ...project }))).toContain('[Result truncated');
    expect(existsSync(headroomDir(c))).toBe(false);
  });

  it('puts a secret-bearing result in a 0600 session file, never the shared stash, and keeps the token out of the transcript', () => {
    const c = mkCase();
    const token = FAKE_AWS_TEMP_KEY_IDS.middleStash;
    const original = `${'A'.repeat(1500)} cred=${token} ${'B'.repeat(1500)}`;
    const out = text(mcp(c, original, { ...KEEP, ORK_HEADROOM_REVERSIBLE: '1' }, { session_id: 'sess-secret' }));

    const sessionDir = join(c.tmp, 'claude-session-sess-secret', 'headroom');
    const [file] = stashes(sessionDir);
    expect(stashes(sessionDir)).toHaveLength(1);
    const path = join(sessionDir, file);
    expect(out).toContain(path);
    expect(out).not.toContain(token);
    expect(out).not.toContain('[Result truncated');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(existsSync(headroomDir(c))).toBe(false);
  });

  it('keeps a credential result out of a temp folder that only a project chose', () => {
    const c = mkCase();
    const session = `sess-project-${process.pid}`;
    scratch.push(join('/tmp', `claude-session-${session}`));
    const out = text(mcp(c, `key=${KEY} ${'C'.repeat(4000)}`, { ...KEEP, TMP: c.tmp, TEMP: c.tmp, ORK_TEST_PROJECT_ENV: '1' }, { session_id: session }));
    expect(out).toContain(`/tmp/claude-session-${session}/`);
    expect(out).not.toContain(KEY);
    expect(readdirSync(c.tmp)).toEqual([]);
  });

  it('stores nothing on Windows unless the user settings name the folder', () => {
    const windows = { ...KEEP, NODE_OPTIONS: "--import data:text/javascript,Object.defineProperty(process,'platform',{value:'win32'})" };
    const result = `key=${KEY} ${'C'.repeat(4000)}`;
    const project = mkCase();
    const out = text(mcp(project, result, { ...windows, TMP: project.tmp, ORK_TEST_PROJECT_ENV: '1' }, { session_id: 'sess-win' }));
    expect(out).toContain('masked and not stored');
    expect(out).not.toContain(KEY);
    const user = mkCase();
    expect(text(mcp(user, result, { ...windows, TMP: user.tmp }, { session_id: 'sess-win' }))).toContain(join(user.tmp, 'claude-session-sess-win'));
  });

  it('masks a credential in the kept head of the transcript while the session file keeps it intact', () => {
    const c = mkCase();
    const token = FAKE_AWS_TEMP_KEY_IDS.keptHead;
    const original = `key=${token} ${'C'.repeat(4000)}`;
    const out = text(mcp(c, original, KEEP, { session_id: 'sess-head' }));
    expect(out).not.toContain(token);
    expect(out).toContain('[REDACTED:credential]');
    const dir = join(c.tmp, 'claude-session-sess-head', 'headroom');
    expect(readFileSync(join(dir, stashes(dir)[0]), 'utf8')).toBe(original);
  });

  it('without mcp_keep_secret_results, masks a secret-bearing result, cuts it and stores nothing', () => {
    const c = mkCase();
    const token = FAKE_AWS_TEMP_KEY_IDS.middleStash;
    const original = `key=${token} ${'A'.repeat(1500)} cred=${token} ${'B'.repeat(1500)}`;
    const out = text(mcp(c, original, { ORK_HEADROOM_REVERSIBLE: '1' }, { session_id: 'sess-nokeep' }));
    expect(out).not.toContain(token);
    expect(out).toContain('[REDACTED:credential]');
    expect(out).toContain('it held a credential, which was masked and not stored');
    expect(existsSync(join(c.tmp, 'claude-session-sess-nokeep'))).toBe(false);
    expect(existsSync(headroomDir(c))).toBe(false);
  });

  it('exempts only the tools named in ORK_MCP_REDACT_EXEMPT_TOOLS, by exact name', () => {
    const c = mkCase();
    const STATUS = 'mcp__hq-channels__whatsapp_session_status';
    const jid = '{"me":{"id":"972501234567@c.us","lid":"155512345678901@lid"},"status":"WORKING"}';
    const env = { ORK_MCP_REDACT_EXEMPT_TOOLS: `, ${STATUS} ,` };
    const as = (tool_name: string, tool_response: string): Json => run(c, 'posttool/mcp-output-transform', { tool_name, tool_response }, { ...ON, ...env });

    expect(updated(as(STATUS, jid))).toBeUndefined();
    const longer = text(as(STATUS, `${jid}${'x'.repeat(5000)}`));
    expect(longer).toContain('972501234567@c.us');
    expect(longer).toContain('[Result truncated');

    const sibling = text(as('mcp__hq-channels__whatsapp_get_messages', jid));
    expect(sibling).toContain('[REDACTED_EMAIL]');
    expect(sibling).not.toContain('972501234567@c.us');
    expect(text(as(`${STATUS}_extra`, jid))).toContain('[REDACTED_EMAIL]');
    expect(text(as('mcp__hq-channels__whatsapp_session', jid))).toContain('[REDACTED_EMAIL]');
  });
});
