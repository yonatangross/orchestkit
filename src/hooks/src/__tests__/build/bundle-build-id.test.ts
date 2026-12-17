/**
 * Every bundle one build writes carries the same build id (banner line 2), and the id is not
 * the placeholder. bin/run-hook.mjs blocks a hook whose candidate bundles carry different ids,
 * so a build that stamped only some bundles, or none, would block the review gate or let a
 * leftover skill.mjs through. Runs the real esbuild.config.mjs into a temp dir
 * (ORK_HOOKS_OUT_DIR, #4334).
 */

import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

  // The id must follow the source: a constant id (or one hashed over names only) would pass the
  // test above and still let a leftover skill.mjs from an older build look current. The real
  // sources are too big to edit in a test, so this builds a copy of the config over three tiny
  // entry files in a temp dir (node_modules symlinked so `esbuild` resolves).
  it('same source gives the same id, changed source gives a different one', () => {
    const work = mkdtempSync(join(tmpdir(), 'ork-build-id-src-'));
    try {
      copyFileSync(join(HOOKS_DIR, 'esbuild.config.mjs'), join(work, 'esbuild.config.mjs'));
      symlinkSync(join(HOOKS_DIR, 'node_modules'), join(work, 'node_modules'), 'dir');
      const names = ['pretool', 'posttool', 'skill'];
      mkdirSync(join(work, 'src'));
      writeFileSync(join(work, 'bundles.json'), JSON.stringify(Object.fromEntries(names.map((n) => [n, `src/${n}.ts`]))));
      const write = (name: string, body: string) => writeFileSync(join(work, 'src', `${name}.ts`), `export const ${name} = ${JSON.stringify(body)};\n`);
      for (const n of names) write(n, `${n} v1`);

      const idOf = (label: string) => {
        const out = join(work, `out-${label}`);
        const r = spawnSync(process.execPath, ['esbuild.config.mjs'], {
          cwd: work,
          env: { ...process.env, ORK_HOOKS_OUT_DIR: out },
          encoding: 'utf8',
        });
        expect(r.status, r.stderr).toBe(0);
        const ids = names.map((n) => readBuildId(join(out, `${n}.mjs`)));
        expect(new Set(ids).size).toBe(1);
        return ids[0];
      };

      const first = idOf('first');
      expect(first).toMatch(/^[0-9a-f]{16}$/);
      expect(idOf('again')).toBe(first);

      // One bundle's source changes: the id changes, and it changes in every bundle.
      write('skill', 'skill v2');
      const changed = idOf('changed');
      expect(changed).toMatch(/^[0-9a-f]{16}$/);
      expect(changed).not.toBe(first);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
