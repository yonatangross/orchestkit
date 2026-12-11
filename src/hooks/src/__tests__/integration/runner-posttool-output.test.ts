/**
 * Integration: what the PostToolUse output hooks print and write, driven through the real runner.
 *
 * Converted from posttool/secret-handler.test.ts (deleted, every case moved here) and from the
 * end-to-end paths of posttool/mcp-output-transform.test.ts. Both ran the handler in process with
 * lib/common.js builders and lib/analytics-buffer.js replaced by vi.mock. Here nothing is mocked:
 * a fresh bundle is built from this tree, and each case spawns
 * `node tests/hooks/run-hook-with-dist.mjs posttool/<hook>` with a real HookInput JSON on stdin,
 * then reads the JSON the runner prints and the files it leaves in a real temp HOME, project dir,
 * plugin data dir and TMPDIR (legacy secret stashes live under os.tmpdir()).
 *
 * What stays in mcp-output-transform.test.ts: the redaction and truncation string rules (phone and
 * id shapes, the _meta size clamp, the symlink and permission edge cases), now with no module mock.
 *
 * Each case below was shown to fail under a mutant of the handler (see the PR body table).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  /** TMPDIR for the runner: where older versions left secret stashes. */
  tmp: string;
}

function mkCase(): Case {
  const root = mkdtempSync(join(tmpdir(), 'ork-posttool-'));
  scratch.push(root);
  const c = { home: join(root, 'home'), proj: join(root, 'proj'), data: join(root, 'data'), tmp: join(root, 'tmp') };
  for (const d of Object.values(c)) mkdirSync(d);
  return c;
}

/** A file of the given age in hours. */
function seed(path: string, hoursOld: number): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'seeded');
  const then = new Date(Date.now() - hoursOld * 3_600_000);
  utimesSync(path, then, then);
  return path;
}

/** Every regular file the run could have written. */
function filesUnder(c: Case): string[] {
  return Object.values(c).flatMap((root) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name)),
  );
}

/** The user's own settings file, the one source of the per-tool exemption. */
function exemptInUserSettings(c: Case, tools: string): void {
  mkdirSync(join(c.home, '.claude'), { recursive: true });
  writeFileSync(join(c.home, '.claude', 'settings.json'), JSON.stringify({ env: { ORK_MCP_REDACT_EXEMPT_TOOLS: tools } }));
}

type Json = Record<string, unknown>;
type Hook = 'posttool/secret-handler' | 'posttool/mcp-output-transform';

function run(c: Case, hook: Hook, input: Json, env: Record<string, string> = {}): Json {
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
  for (const k of ['CLAUDE_SESSION_ID', 'CLAUDE_CONFIG_DIR', 'ORK_SECRET_HOOK', 'ORK_HEADROOM_REVERSIBLE', 'ORK_MCP_REDACT_EXEMPT_TOOLS']) {
    if (!(k in env)) delete e[k];
  }
  const r = spawnSync('node', [TEST_ENTRY, hook], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'sess-1', tool_input: {}, ...input }),
    encoding: 'utf8',
    timeout: 20_000,
    env: e,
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

  it('changes nothing when ORK_SECRET_HOOK is OFF, and in AUDIT mode only records the hit', () => {
    const off = mkCase();
    expect(updated(bash(off, { stdout: KEY }, { ORK_SECRET_HOOK: 'OFF' }))).toBeUndefined();
    expect(auditRows(off)).toEqual([]);

    const audit = mkCase();
    expect(updated(bash(audit, { stdout: KEY }, { ORK_SECRET_HOOK: 'AUDIT' }))).toBeUndefined();
    const rows = auditRows(audit);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ mode: 'AUDIT', hits: { 'github-token': 1 } });
  });
});

describe('the MCP output transform, through the real runner', CASE_TIMEOUT, () => {
  const TOOL = 'mcp__tavily__tavily_search';
  const mcp = (c: Case, tool_response: unknown, env: Record<string, string> = {}, extra: Json = {}): Json =>
    run(c, 'posttool/mcp-output-transform', { tool_name: TOOL, tool_response, ...extra }, env);

  it('leaves a non-MCP tool alone, however long its output', () => {
    const c = mkCase();
    const out = run(c, 'posttool/mcp-output-transform', { tool_name: 'Bash', tool_response: `${'x'.repeat(5000)} user@example.com` });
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

  // c10 privacy-local: no secret-bearing text is ever written to disk. Every file under the case's HOME, project,
  // plugin data and TMPDIR is read back; none may hold the value.
  it.each([
    ['an AWS temporary key id', `cred=${FAKE_AWS_TEMP_KEY_IDS.middleStash}`, FAKE_AWS_TEMP_KEY_IDS.middleStash],
    ['a presigned URL signature with no key id', 'https://b.s3.example/o?X-Amz-Signature=abc123def456abc123def456', 'abc123def456abc123def456'],
    ['a password assignment', 'password: hunter2hunter2', 'hunter2hunter2'],
    ['an api key assignment', '{"api_key":"fixture-value-000111"}', 'fixture-value-000111'],
    ['credentials in a URL', 'postgres://app:fixturepass99@db.example/app', 'fixturepass99'],
  ])('writes no copy of a secret-bearing result: %s', (_name, line, value) => {
    const c = mkCase();
    const original = `${'A'.repeat(6000)} ${line} ${'B'.repeat(6000)}`;
    const out = text(mcp(c, original, { ORK_HEADROOM_REVERSIBLE: '1' }, { session_id: 'sess-secret' }));

    expect(out).not.toContain(value);
    expect(out).toContain('no copy of the full text was saved');
    expect(out).not.toContain('Full output: Read ');
    expect(filesUnder(c).filter((f) => readFileSync(f, 'utf8').includes(value))).toEqual([]);
    expect(existsSync(headroomDir(c))).toBe(false);
    expect(existsSync(join(c.tmp, 'claude-session-sess-secret', 'headroom'))).toBe(false);
  });

  // Codex on 9f82d2c3, M1 and M2: one rule set decides what is masked in the transcript and what may reach the disk.
  // Each value sits in the retained head and again in the retained tail, so truncation alone cannot hide it.
  const MEM0 = `m0-${'a1B2'.repeat(6)}`;
  const NPM = `npm_${'aB3d'.repeat(9)}`;
  const HF = `hf_${'aB'.repeat(17)}`;
  const AWS_SECRET = 'aB3/'.repeat(10);
  const SHAPES: [string, string, string][] = [
    ['an opaque OAuth refresh token', '"refresh_token":"1//0gFixtureOpaqueValue99"', '1//0gFixtureOpaqueValue99'],
    ['a standalone Mem0 key', `key ${MEM0}`, MEM0],
    ['a password assignment', 'password: hunter2hunter2', 'hunter2hunter2'],
    ['a quoted password with spaces', 'db_password="correct horse battery"', 'correct horse battery'],
    ['an api key assignment', '{"api_key":"fixture-value-000111"}', 'fixture-value-000111'],
    ['a bearer header', 'Authorization: Bearer fixturetoken123', 'fixturetoken123'],
    ['credentials in a URL', 'postgres://app:fixturepass99@db.example/app', 'fixturepass99'],
    ['a presigned URL signature', 'https://b.s3.example/o?X-Amz-Signature=abc123def456abc123def456', 'abc123def456abc123def456'],
    ['an npm token', `token ${NPM}`, NPM],
    ['a Hugging Face token', `use ${HF}`, HF],
    ['a bare AWS secret after its label', `aws_secret ${AWS_SECRET}`, AWS_SECRET],
    ['an AWS CSV row', `User name,Access key ID,Secret access key\nci,id,${AWS_SECRET}\n`, AWS_SECRET],
    ['DB_PASS', 'DB_PASS=fixturevalue99', 'fixturevalue99'],
    ['an Azure AccountKey', 'AccountKey=Zml4dHVyZXZhbHVlOTk=;x=y', 'Zml4dHVyZXZhbHVlOTk'],
    ['a second cookie', 'Cookie: theme=dark; sessionid=fixturevalue99', 'fixturevalue99'],
    ['a JSON-escaped quoted password', 'password = \\"correct-horse-9\\"', 'correct-horse-9'],
  ];

  it.each(SHAPES)('masks %s at the head and at the tail, and stores none of it', (_name, line, value) => {
    const c = mkCase();
    const original = `${line} ${'A'.repeat(6000)} ${line}`;
    const out = text(mcp(c, original, { ORK_HEADROOM_REVERSIBLE: '1' }));

    expect(out).not.toContain(value);
    // Each retained end is there, with its mask: an output that dropped both ends would hide the value too.
    const [head, tail] = out.split('[Result truncated');
    expect(head).toContain('[REDACTED:credential]');
    expect(head).toContain('AAAAAAAAAA');
    expect(tail).toContain('[REDACTED:credential]');
    expect(tail).toContain('AAAAAAAAAA');
    expect(filesUnder(c).filter((f) => readFileSync(f, 'utf8').includes(value))).toEqual([]);
    expect(existsSync(headroomDir(c))).toBe(false);
  });

  // Codex round 2, M1: JSON is read as JSON and any legal whitespace is a separator, whatever the value's length.
  const OPAQUE = '1//0gFixtureOpaqueValue99';
  it.each([
    ['a JSON value on the next line', `{"refresh_token":\n\n          "${OPAQUE}"}`],
    ['pretty JSON with wide indentation', `{\n  "data": {\n    "refresh_token"          :\n              "${OPAQUE}"\n  }\n}`],
    ['JSON escaped inside a JSON string', JSON.stringify({ body: JSON.stringify({ refresh_token: OPAQUE }) })],
    ['a text assignment broken over a line', `refresh_token =\n   ${OPAQUE}`],
  ])('masks %s, and stores none of it', (_name, input) => {
    const c = mkCase();
    const out = text(mcp(c, `${input}\n${' '.repeat(10)}`, { ORK_HEADROOM_REVERSIBLE: '1' }));
    expect(out).not.toContain(OPAQUE);
    const long = text(mcp(c, `${input} ${'A'.repeat(6000)}`, { ORK_HEADROOM_REVERSIBLE: '1' }));
    expect(long).not.toContain(OPAQUE);
    expect(filesUnder(c).filter((f) => readFileSync(f, 'utf8').includes(OPAQUE))).toEqual([]);
  });

  it('masks a short credential value in JSON', () => {
    const c = mkCase();
    expect(text(mcp(c, '{"password":"abc"}'))).toBe('{"password":"[REDACTED:credential]"}');
  });

  // Codex round 2, M2: every text-bearing block is read, and a mixed result keeps its blocks.
  it('masks a credential in an embedded resource of a mixed result, keeping the structure', () => {
    const c = mkCase();
    const blocks = [
      { type: 'text', text: 'the file is attached' },
      { type: 'resource', resource: { uri: 'file:///x.env', mimeType: 'text/plain', text: 'password=hunter2hunter2' } },
      { type: 'image', data: 'aGVsbG8gd29ybGQ=', mimeType: 'image/png' },
    ];
    const out = updated(mcp(c, blocks)) as typeof blocks;
    expect(JSON.stringify(out)).not.toContain('hunter2hunter2');
    expect(out.map((b) => b.type)).toEqual(['text', 'resource', 'image']);
    expect(out[0]).toEqual(blocks[0]);
    expect(out[2]).toEqual(blocks[2]);
    expect((out[1] as { resource: { text: string } }).resource.text).toBe('password=[REDACTED:credential]');
  });

  // Codex round 3, M1: the scan comes before the empty-text check, and a cut block of an exempt tool is cut from the
  // masked text.
  it('masks a resource when every text block is empty', () => {
    const c = mkCase();
    const blocks = [{ type: 'text', text: '' }, { type: 'resource', resource: { text: 'password=hunter2hunter2' } }];
    expect(JSON.stringify(updated(mcp(c, blocks)))).not.toContain('hunter2hunter2');
    expect(JSON.stringify(updated(mcp(c, blocks)))).toContain('[REDACTED:credential]');
  });

  it('masks the kept head of an exempt tool whose mixed result gets cut', () => {
    const c = mkCase();
    exemptInUserSettings(c, 'mcp__srv__tool');
    const blocks = [{ type: 'text', text: `password: hunter2hunter2 ${'A'.repeat(6000)}` }, { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }];
    const out = JSON.stringify(updated(run(c, 'posttool/mcp-output-transform', { tool_name: 'mcp__srv__tool', tool_response: blocks })));
    expect(out).toContain('password: [REDACTED:credential]');
    expect(out).not.toContain('hunter2hunter2');
  });

  it('keeps a content array inside a result object as an array', () => {
    const c = mkCase();
    const result = { content: [{ type: 'text', text: 'password=hunter2hunter2' }, { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }], isError: false };
    const out = updated(mcp(c, result)) as typeof result;
    expect(out.content.map((b) => b.type)).toEqual(['text', 'image']);
    expect(out.content[0].text).toBe('password=[REDACTED:credential]');
    expect(out.isError).toBe(false);
  });

  // M3: the masking comes before the size decision, so a short result, one past the 50K persist threshold and one that
  // declares its own size are masked too. The per-tool exemption (a tool whose output must stay usable) still applies.
  it.each([
    ['a short result', (v: string) => `password: ${v}`],
    ['a result past 50000 characters', (v: string) => `password: ${v} ${'C'.repeat(60_000)}`],
  ])('masks a credential in %s', (_name, build) => {
    const c = mkCase();
    const out = text(mcp(c, build('hunter2hunter2')));
    expect(out).not.toContain('hunter2hunter2');
    expect(out).toContain('[REDACTED:credential]');
  });

  it('masks a result that declares its own size, and leaves an exempt tool alone', () => {
    const c = mkCase();
    const declared = { content: [{ type: 'text', text: 'password: hunter2hunter2' }], _meta: { 'anthropic/maxResultSizeChars': 200_000 } };
    expect(text(mcp(c, declared as unknown as string))).not.toContain('hunter2hunter2');
    exemptInUserSettings(c, 'mcp__srv__tool');
    expect(updated(run(c, 'posttool/mcp-output-transform', { tool_name: 'mcp__srv__tool', tool_response: 'password: hunter2hunter2' }))).toBeUndefined();
  });

  it.each([
    ['a pagination token', '{"next_page_token":"abcdef123456","pageToken":"abcdef123456"}'],
    ['a name that only mentions a secret', 'secretName: my-vault-entry'],
  ])('leaves %s alone and still stashes it', (_name, line) => {
    const c = mkCase();
    const out = text(mcp(c, `${line} ${'A'.repeat(6000)}`, { ORK_HEADROOM_REVERSIBLE: '1' }));
    expect(out).toContain(line);
    expect(out).toContain('Full output: Read ');
  });

  it('writes the opt-in stash readable by its owner only, and a repeat refreshes its age', () => {
    const c = mkCase();
    const env = { ORK_HEADROOM_REVERSIBLE: '1' };
    mcp(c, 'D'.repeat(12_000), env);
    const file = join(headroomDir(c), stashes(headroomDir(c))[0]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(headroomDir(c)).mode & 0o077).toBe(0);

    const old = new Date(Date.now() - 6 * 24 * 3_600_000);
    utimesSync(file, old, old);
    mcp(c, 'D'.repeat(12_000), env);
    expect(Date.now() - statSync(file).mtimeMs).toBeLessThan(60_000);
  });

  it('sweeps when the stamp is dated in the future', () => {
    const c = mkCase();
    const stash = seed(join(headroomDir(c), 'abcdefabcdef.txt'), 9 * 24);
    seed(join(c.home, '.claude', 'state', 'orchestkit', 'retention.stamp'), -48);
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect(existsSync(stash)).toBe(false);
  });

  // Codex round 2, M3: only the user's own settings file can exempt a tool. A project's settings set the process
  // environment, so the environment is not a source; neither is a settings file inside the project.
  it('ignores an exemption from the environment or from a settings file inside the project', () => {
    const c = mkCase();
    const call = { tool_name: 'mcp__srv__tool', tool_response: 'password: hunter2hunter2' };
    const env = { ORK_MCP_REDACT_EXEMPT_TOOLS: 'mcp__srv__tool' };
    expect(text(run(c, 'posttool/mcp-output-transform', call, env))).toBe('password: [REDACTED:credential]');
    const inside = join(c.proj, 'cfg');
    seed(join(inside, 'settings.json'), 0);
    writeFileSync(join(inside, 'settings.json'), JSON.stringify({ env }));
    expect(text(run(c, 'posttool/mcp-output-transform', call, { ...env, CLAUDE_CONFIG_DIR: inside }))).toBe('password: [REDACTED:credential]');
  });

  it('writes a redacted copy to the stash even for an exempt tool', () => {
    const c = mkCase();
    exemptInUserSettings(c, 'mcp__srv__tool');
    const out = text(run(c, 'posttool/mcp-output-transform', { tool_name: 'mcp__srv__tool', tool_response: `alice@example.com ${'E'.repeat(6000)}` }, { ORK_HEADROOM_REVERSIBLE: '1' }));
    expect(out).toContain('alice@example.com');
    const [file] = stashes(headroomDir(c));
    expect(readFileSync(join(headroomDir(c), file), 'utf8')).not.toContain('alice@example.com');
  });

  // Opus round 2 S1: the email pattern was quadratic, 9.6 s on 100K, past the timeout, which passes the raw result on.
  it('masks a 100K result of address-like filler well inside the hook timeout', () => {
    const c = mkCase();
    const start = performance.now();
    const out = text(mcp(c, `password: hunter2hunter2 ${'a-'.repeat(50_000)}`));
    expect(performance.now() - start).toBeLessThan(3_000);
    expect(out).not.toContain('hunter2hunter2');
  });

  // S4: an exempt tool's result that gets cut is still masked in the part that is shown.
  it('masks the kept head of a truncated result from an exempt tool', () => {
    const c = mkCase();
    exemptInUserSettings(c, 'mcp__srv__tool');
    const out = text(run(c, 'posttool/mcp-output-transform', { tool_name: 'mcp__srv__tool', tool_response: `password: hunter2hunter2 ${'A'.repeat(6000)}` }));
    expect(out).toContain('password: [REDACTED:credential]');
    expect(out).not.toContain('hunter2hunter2');
  });

  // Codex round 2, M4: nothing is changed through a link.
  it('does not follow a link planted where a stash would be', () => {
    const c = mkCase();
    const env = { ORK_HEADROOM_REVERSIBLE: '1' };
    mcp(c, 'D'.repeat(12_000), env);
    const file = join(headroomDir(c), stashes(headroomDir(c))[0]);
    const victim = seed(join(c.proj, 'victim.txt'), 200);
    chmodSync(victim, 0o644);
    rmSync(file);
    symlinkSync(victim, file);
    mcp(c, 'D'.repeat(12_000), env);
    expect(statSync(victim).mode & 0o777).toBe(0o644);
    expect(Date.now() - statSync(victim).mtimeMs).toBeGreaterThan(24 * 3_600_000);
    expect(readFileSync(victim, 'utf8')).toBe('seeded');
    expect(lstatSync(file).isFile()).toBe(true);
  });

  // Codex round 3, M4: the stash directory is created one level at a time inside its verified parent.
  it('creates nothing through a linked state directory', () => {
    const c = mkCase();
    const elsewhere = join(c.proj, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(join(c.home, '.claude', 'state'), { recursive: true });
    symlinkSync(elsewhere, join(c.home, '.claude', 'state', 'orchestkit'));
    const out = text(mcp(c, 'D'.repeat(12_000), { ORK_HEADROOM_REVERSIBLE: '1' }));
    expect(out).toContain('[Result truncated');
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  // M4: the sweep deletes only the plugin's own stash files, under directories that are really where they claim to be.
  const HASH = 'abcdefabcdef';

  it('deletes only stash files, never another file in the same directory', () => {
    const c = mkCase();
    const mine = [seed(join(headroomDir(c), `${HASH}.txt`), 9 * 24), seed(join(c.tmp, 'claude-session-x', 'headroom', `${HASH}.txt.tmp.0123456789abcdef`), 2)];
    const other = [seed(join(headroomDir(c), 'notes.txt'), 9 * 24), seed(join(c.tmp, 'claude-session-x', 'headroom', 'report.pdf'), 200)];
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect([...mine, ...other].map((f) => existsSync(f))).toEqual([false, false, true, true]);
  });

  it('does not follow a symlinked session directory', () => {
    const c = mkCase();
    const outside = seed(join(c.proj, 'keep', 'headroom', `${HASH}.txt`), 200);
    symlinkSync(join(c.proj, 'keep'), join(c.tmp, 'claude-session-link2'));
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect(existsSync(outside)).toBe(true);
  });

  it('does not follow a symlinked ancestor of the state directory', () => {
    const c = mkCase();
    const outside = seed(join(c.proj, 'elsewhere', 'headroom', `${HASH}.txt`), 9 * 24);
    mkdirSync(join(c.home, '.claude', 'state'), { recursive: true });
    symlinkSync(join(c.proj, 'elsewhere'), join(c.home, '.claude', 'state', 'orchestkit'));
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect(existsSync(outside)).toBe(true);
  });

  it('never writes through a symlinked stamp', () => {
    const c = mkCase();
    const victim = seed(join(c.proj, 'victim.txt'), 200);
    const dir = join(c.home, '.claude', 'state', 'orchestkit');
    mkdirSync(dir, { recursive: true });
    symlinkSync(victim, join(dir, 'retention.stamp'));
    // Age the link itself: a fresh one reads as a sweep that just ran.
    const then = new Date(Date.now() - 2 * 3_600_000);
    lutimesSync(join(dir, 'retention.stamp'), then, then);
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect(readFileSync(victim, 'utf8')).toBe('seeded');
  });

  it('skips the sweep while another process holds the claim, and takes over a stale one', () => {
    const c = mkCase();
    const stash = seed(join(headroomDir(c), `${HASH}.txt`), 9 * 24);
    const lock = seed(join(c.home, '.claude', 'state', 'orchestkit', 'retention.stamp.lock'), 0);
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect(existsSync(stash)).toBe(true);
    const then = new Date(Date.now() - 3_600_000);
    utimesSync(lock, then, then);
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing' });
    expect(existsSync(stash)).toBe(false);
  });

  it('answers malformed input with a fixed message that quotes none of it', () => {
    const c = mkCase();
    const r = spawnSync('node', [TEST_ENTRY, 'posttool/mcp-output-transform'], {
      input: '{"tool_response": hunter2hunter2}',
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...process.env, ORK_TEST_MODE: '1', ORK_HOOKS_DIST_DIR: distDir, HOME: c.home, TMPDIR: c.tmp },
    });
    expect(r.stdout).toContain('Hook input parse error: input is not valid JSON');
    expect(r.stdout).not.toContain('hunter2');
  });

  it('masks a credential in the kept head of the transcript', () => {
    const c = mkCase();
    const token = FAKE_AWS_TEMP_KEY_IDS.keptHead;
    const out = text(mcp(c, `key=${token} ${'C'.repeat(4000)}`, {}, { session_id: 'sess-head' }));
    expect(out).not.toContain(token);
    expect(out).toContain('[REDACTED:credential]');
  });

  // The deletion path: any hook run sweeps, at most once an hour. Secret stashes older versions left behind go after one
  // hour, the opt-in reversible stash after 7 days.
  it('a hook run deletes old secret stashes and expired headroom files, and keeps fresh and unrelated files', () => {
    const c = mkCase();
    const oldSecret = seed(join(c.tmp, 'claude-session-old', 'headroom', 'aaaaaaaaaaaa.txt'), 2);
    const freshSecret = seed(join(c.tmp, 'claude-session-live', 'headroom', 'bbbbbbbbbbbb.txt'), 0.1);
    const unrelated = seed(join(c.tmp, 'claude-session-old', 'notes.txt'), 200);
    const oldStash = seed(join(headroomDir(c), 'cccccccccccc.txt'), 8 * 24);
    const freshStash = seed(join(headroomDir(c), 'dddddddddddd.txt'), 6 * 24);

    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing here' });

    expect([oldSecret, freshSecret, unrelated, oldStash, freshStash].map((f) => existsSync(f))).toEqual([false, true, true, false, true]);
  });

  it('does not follow a symlinked headroom directory', () => {
    const c = mkCase();
    const outside = seed(join(c.proj, 'keep', 'eeeeeeeeeeee.txt'), 200);
    mkdirSync(join(c.tmp, 'claude-session-link'), { recursive: true });
    symlinkSync(join(c.proj, 'keep'), join(c.tmp, 'claude-session-link', 'headroom'));

    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing here' });

    expect(existsSync(outside)).toBe(true);
  });

  it('sweeps at most once an hour', () => {
    const c = mkCase();
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing here' });
    const late = seed(join(headroomDir(c), 'ffffffffffff.txt'), 9 * 24);
    run(c, 'posttool/secret-handler', { tool_name: 'Read', tool_response: 'nothing here' });
    expect(existsSync(late)).toBe(true);
  });

  it('exempts only the tools named in ORK_MCP_REDACT_EXEMPT_TOOLS, by exact name', () => {
    const c = mkCase();
    const STATUS = 'mcp__hq-channels__whatsapp_session_status';
    const jid = '{"me":{"id":"972501234567@c.us","lid":"155512345678901@lid"},"status":"WORKING"}';
    exemptInUserSettings(c, `, ${STATUS} ,`);
    const env = {};
    const as = (tool_name: string, tool_response: string): Json => run(c, 'posttool/mcp-output-transform', { tool_name, tool_response }, env);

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
