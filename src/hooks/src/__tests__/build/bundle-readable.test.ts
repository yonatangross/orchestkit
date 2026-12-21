/**
 * The shipped hook bundles are readable and each stays under the plugin directory's
 * 256 KiB per-file line (pre-submission checklist: minified code and non-image files over
 * 256 KiB are held for a human reviewer). Runs the real esbuild.config.mjs into a temp dir
 * (ORK_HOOKS_OUT_DIR, #4334), so a config change that turns minify back on fails here.
 */

import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(__dirname, '..', '..', '..');
const LIMIT = 256 * 1024;

describe('shipped hook bundles are readable and under 256 KiB', () => {
  it('builds unminified bundles below the directory file-size line', () => {
    const out = mkdtempSync(join(tmpdir(), 'ork-readable-'));
    try {
      const r = spawnSync(process.execPath, ['esbuild.config.mjs'], {
        cwd: HOOKS_DIR,
        env: { ...process.env, ORK_HOOKS_OUT_DIR: out },
        encoding: 'utf8',
      });
      expect(r.status, r.stderr).toBe(0);
      const bundles = readdirSync(out).filter((f) => f.endsWith('.mjs'));
      expect(bundles.sort()).toEqual(['posttool.mjs', 'pretool.mjs', 'skill.mjs']);
      for (const b of bundles) {
        const file = join(out, b);
        const size = statSync(file).size;
        const code = readFileSync(file, 'utf8');
        // Catch external imports and inlined oracle code in every shipped entry.
        const map = JSON.parse(readFileSync(`${file}.map`, 'utf8')) as { sources: string[] };
        expect(map.sources.filter(path => path.includes('/unbash/')), b).toEqual([]);
        expect(code.includes('unbash'), b).toBe(false);
        expect(size, `${b} is ${size} bytes`).toBeLessThan(LIMIT);
        // Raw shell parser markers make a text bundle look binary to file readers.
        const controls = [...code].filter(c => c < ' ' && !'\t\n\r'.includes(c));
        expect(controls, b).toEqual([]);
        const lines = code.split('\n');
        const longest = Math.max(...lines.map((l) => l.length));
        // Minified esbuild output puts whole modules on one line; readable output does not.
        expect(longest, `${b} has a ${longest}-character line: is it minified?`).toBeLessThan(2000);
        expect(lines.length, b).toBeGreaterThan(size / 120);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
});
