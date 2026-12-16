/**
 * Every bundle one build writes carries the same build id (banner line 2), and the id is not
 * the placeholder. bin/run-hook.mjs blocks a hook whose candidate bundles carry different ids,
 * so a build that stamped only some bundles, or none, would block the review gate or let a
 * leftover skill.mjs through. Runs the real esbuild.config.mjs into a temp dir
 * (ORK_HOOKS_OUT_DIR, #4334).
 */

import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBuildId } from '../../../bin/bundle-map.mjs';

const __dirname = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(__dirname, '..', '..', '..');

describe('bundle build id', () => {
  it('stamps one id, not the placeholder, as line 2 of every bundle', () => {
    const out = mkdtempSync(join(tmpdir(), 'ork-build-id-'));
    try {
      const r = spawnSync(process.execPath, ['esbuild.config.mjs'], {
        cwd: HOOKS_DIR,
        env: { ...process.env, ORK_HOOKS_OUT_DIR: out },
        encoding: 'utf8',
      });
      expect(r.status, r.stderr).toBe(0);
      const bundles = readdirSync(out).filter((f) => f.endsWith('.mjs')).sort();
      expect(bundles).toEqual(['posttool.mjs', 'pretool.mjs', 'skill.mjs']);
      const ids = bundles.map((b) => readBuildId(join(out, b)));
      expect(ids[0]).toMatch(/^[0-9a-f]{16}$/);
      expect(ids[0]).not.toBe('0'.repeat(16));
      expect(new Set(ids).size).toBe(1);
      for (const b of bundles) {
        expect(readFileSync(join(out, b), 'utf8').split('\n')[1]).toBe(`// ork-build-id: ${ids[0]}`);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
