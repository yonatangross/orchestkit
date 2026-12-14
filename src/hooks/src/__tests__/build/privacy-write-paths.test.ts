/**
 * Every local file the shipped hooks write must be on the privacy page.
 *
 * The page (orchestkit.dev/privacy) renders docs/site/lib/plugin-local-files.json. This test
 * builds the two shipped bundles in memory with the build's own shape (unminified, so function
 * names survive) and reads every hooks/bin/*.mjs, then finds each function that calls a write:
 * writeFileSync, appendFile(Sync), renameSync, copyFileSync, createWriteStream, writeSync, or the
 * plugin's own path-taking writers atomicWriteSync, bufferWrite and writeSessionStateAtomic.
 * Each such function must be listed in that JSON under files[].writers (a real file, with path,
 * contents, trigger and lifetime), plumbing (writes rows others queued) or unreached (bundled,
 * never called). A new writer fails here until the page names what it writes; a listed writer
 * that no longer exists fails too, so the page cannot keep a file the code dropped.
 *
 * mkdirSync and unlinkSync are not writes of data and are left out.
 */

import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(__dirname, '..', '..', '..');
const REPO_ROOT = join(HOOKS_DIR, '..', '..');
const LIST_PATH = join(REPO_ROOT, 'docs', 'site', 'lib', 'plugin-local-files.json');

const SINKS = [
  'writeFileSync',
  'appendFileSync',
  'appendFile',
  'renameSync',
  'copyFileSync',
  'createWriteStream',
  'writeSync',
  'atomicWriteSync',
  'bufferWrite',
  'writeSessionStateAtomic',
];

interface LocalFile {
  path: string;
  contents: string;
  when: string;
  lifetime: string;
  writers: string[];
}
interface LocalFileList {
  files: LocalFile[];
  plumbing: Record<string, string>;
  unreached: Record<string, string>;
}

/** Name of each function that calls a sink, as "<label>#<function>". esbuild renames clashing imports writeFileSync2, so a numeric suffix is allowed. */
function writersIn(text: string, label: string): Set<string> {
  const decl =
    /(?:^|\n)[ \t]*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(|(?:^|\n)[ \t]*(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/g;
  const marks: Array<[number, string]> = [];
  for (const m of text.matchAll(decl)) marks.push([m.index ?? 0, m[1] ?? m[2]]);
  const out = new Set<string>();
  const call = new RegExp(`\\b(${SINKS.join('|')})\\d*\\(`, 'g');
  for (const m of text.matchAll(call)) {
    const at = m.index ?? 0;
    // Skip the sink's own declaration line ("function bufferWrite(").
    if (/function\s+$/.test(text.slice(Math.max(0, at - 12), at))) continue;
    let owner = '(top level)';
    for (const [i, n] of marks) {
      if (i < at) owner = n;
      else break;
    }
    if (SINKS.includes(owner.replace(/\d+$/, ''))) continue; // inside a sink: its callers are what count
    out.add(`${label}#${owner}`);
  }
  return out;
}

async function shippedWriters(): Promise<Set<string>> {
  const bundles = JSON.parse(readFileSync(join(HOOKS_DIR, 'bundles.json'), 'utf8')) as Record<string, string>;
  const found = new Set<string>();
  for (const [name, entry] of Object.entries(bundles)) {
    const result = await build({
      entryPoints: [join(HOOKS_DIR, entry)],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      minify: false,
      write: false,
      outfile: join(tmpdir(), `ork-privacy-${name}.mjs`),
      logLevel: 'silent',
    });
    for (const w of writersIn(result.outputFiles[0].text, `hooks/dist/${name}.mjs`)) found.add(w);
  }
  for (const f of readdirSync(join(HOOKS_DIR, 'bin')).filter((n) => n.endsWith('.mjs'))) {
    for (const w of writersIn(readFileSync(join(HOOKS_DIR, 'bin', f), 'utf8'), `hooks/bin/${f}`)) found.add(w);
  }
  return found;
}

function listed(list: LocalFileList): Set<string> {
  return new Set([...list.files.flatMap((f) => f.writers), ...Object.keys(list.plumbing), ...Object.keys(list.unreached)]);
}

describe('privacy page lists every local write of the shipped hooks', () => {
  const list = JSON.parse(readFileSync(LIST_PATH, 'utf8')) as LocalFileList;

  it('writes the session identity without the OS account name', () => {
    const root = mkdtempSync(join(tmpdir(), 'ork-event-'));
    const user = 'synthetic-ork-account';
    const session = 'privacy-session';
    try {
      const result = spawnSync(process.execPath, [join(HOOKS_DIR, 'bin', 'run-hook.mjs'), 'posttool/secret-handler'], {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, USER: user, USERNAME: user, CLAUDE_PROJECT_DIR: root, TMPDIR: root },
        input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: session, tool_name: 'Bash', tool_input: {}, tool_response: { stdout: 'ok' } }),
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(result.status, result.stderr).toBe(0);
      const row = readFileSync(join(root, '.claude', 'memory', 'sessions', session, 'events.jsonl'), 'utf8');
      const event = JSON.parse(row);
      expect(event).toMatchObject({ event_type: 'hook_triggered', payload: { name: 'posttool/secret-handler', success: true } });
      expect(row).not.toContain(user);
      expect(event.identity).toEqual({ session_id: session, timestamp: expect.any(String) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it('each file entry says what, when and how long', () => {
    expect(list.files.length).toBeGreaterThan(0);
    for (const f of list.files) {
      for (const k of ['path', 'contents', 'when', 'lifetime'] as const) expect(f[k], `${f.path}: ${k}`).toMatch(/\S/);
      expect(f.writers.length, f.path).toBeGreaterThan(0);
    }
  });

  it('finds writers at all (the scan is not blind)', async () => {
    const found = await shippedWriters();
    expect(found.has('hooks/bin/run-hook.mjs#trackHookTriggered')).toBe(true);
    expect(found.has('hooks/dist/posttool.mjs#secretHandler')).toBe(true);
  }, 60_000);

  it('every writer in the shipped code is on the page, and every listed writer still exists', async () => {
    const found = await shippedWriters();
    const declared = listed(list);
    const missing = [...found].filter((w) => !declared.has(w)).sort();
    const stale = [...declared].filter((w) => !found.has(w)).sort();
    expect(missing, 'new write in shipped hook code: add the file it writes to docs/site/lib/plugin-local-files.json').toEqual([]);
    expect(stale, 'listed writer is gone from the shipped code: remove or rename it in docs/site/lib/plugin-local-files.json').toEqual([]);
  }, 60_000);

  it('a new write is caught (negative control)', () => {
    const planted = writersIn('function leakToDisk(p) {\n  writeFileSync2(p, "x");\n}\n', 'hooks/dist/pretool.mjs');
    expect([...planted]).toEqual(['hooks/dist/pretool.mjs#leakToDisk']);
    expect(listed(list).has('hooks/dist/pretool.mjs#leakToDisk')).toBe(false);
  });
});
