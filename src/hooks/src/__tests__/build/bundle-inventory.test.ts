/**
 * The build entry point refuses an inventory it cannot build completely.
 *
 * bundles.json is read by esbuild.config.mjs and by the release-owned guards.
 * An empty object used to build zero bundles, exit 0, and leave the old
 * bundles in dist while build-plugins.sh reported them refreshed.
 *
 * Runs a copy of the real config beside a planted bundles.json, so the tree's
 * own inventory and dist are never touched.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function buildWith(inventory: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ork-inventory-'));
  try {
    copyFileSync(join(HOOKS_DIR, 'esbuild.config.mjs'), join(dir, 'esbuild.config.mjs'));
    writeFileSync(join(dir, 'bundles.json'), inventory);
    symlinkSync(join(HOOKS_DIR, 'node_modules'), join(dir, 'node_modules'), 'dir');
    const out = join(dir, 'dist');
    const r = spawnSync(process.execPath, [join(dir, 'esbuild.config.mjs')], {
      cwd: HOOKS_DIR,
      env: { ...process.env, ORK_HOOKS_OUT_DIR: out },
      encoding: 'utf8',
      timeout: 60000,
    });
    return {
      status: r.status,
      output: `${r.stdout}${r.stderr}`,
      wroteStats: existsSync(join(out, 'bundle-stats.json')),
      wroteBundle: existsSync(join(out, 'pretool.mjs')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('build entry point: bundle inventory', () => {
  it.each([
    ['an empty object', '{}'],
    ['an array', '[]'],
    ['a name with a space', '{"bad name": "./src/entries/pretool.ts"}'],
    ['a non-string source', '{"pretool": 1}'],
    ['an empty source', '{"pretool": ""}'],
  ])('rejects %s and writes nothing', { timeout: 90000 }, (_label, inventory) => {
    const r = buildWith(inventory);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('bundles.json');
    expect(r.wroteStats).toBe(false);
  });

  it('control: a complete inventory builds', { timeout: 90000 }, () => {
    const r = buildWith('{"pretool": "./src/entries/pretool.ts"}');
    expect(r.status).toBe(0);
    expect(r.wroteBundle).toBe(true);
  });
});
