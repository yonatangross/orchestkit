/**
 * The home dir guard (vitest.home-guard.ts, vitest.setup.ts) against planted violations.
 * Every violation has a clean control next to it, so a guard that always says "clean" or always
 * says "dirty" fails here. Enforces the claims in vitest.home-guard.ts.
 */
import { describe, expect, it, afterAll } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareRealHome, isStrict, snapshotRealHome } from '../../vitest.home-guard.js';

const made: string[] = [];
function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'ork-guard-fake-home-'));
  made.push(home);
  mkdirSync(join(home, '.claude', 'analytics'), { recursive: true });
  writeFileSync(join(home, '.claude', 'hook-overrides.json'), '{"disabled":[]}\n');
  writeFileSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'), '{"hook":"a"}\n');
  return home;
}
afterAll(() => {
  for (const home of made) rmSync(home, { recursive: true, force: true });
});

describe('the isolation layer', () => {
  it('points this test file at a temp home dir, not the real one', () => {
    const real = process.env.ORK_VITEST_REAL_HOME;
    expect(homedir()).toContain('ork-vitest-home-');
    if (real) expect(homedir()).not.toBe(real);
  });
});

describe('the detection layer', () => {
  it('control: an untouched home dir is clean, strict or not', () => {
    const home = fakeHome();
    const before = snapshotRealHome(home);
    expect(compareRealHome(before, snapshotRealHome(home), true)).toEqual([]);
    expect(compareRealHome(before, snapshotRealHome(home), false)).toEqual([]);
  });

  it('a changed hook-overrides.json is caught, in any mode', () => {
    const home = fakeHome();
    const before = snapshotRealHome(home);
    writeFileSync(join(home, '.claude', 'hook-overrides.json'), '{"disabled":["x"]}\n');
    expect(compareRealHome(before, snapshotRealHome(home), false)).toEqual(['~/.claude/hook-overrides.json changed during the run']);
  });

  it('an overrides file created during the run is caught', () => {
    const home = fakeHome();
    rmSync(join(home, '.claude', 'hook-overrides.json'));
    const before = snapshotRealHome(home);
    writeFileSync(join(home, '.claude', 'hook-overrides.json'), '{}\n');
    expect(compareRealHome(before, snapshotRealHome(home), false)).toHaveLength(1);
  });

  it('appended timing rows fail in strict mode and are tolerated otherwise (live sessions write there)', () => {
    const home = fakeHome();
    const before = snapshotRealHome(home);
    appendFileSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'), '{"hook":"b"}\n');
    const after = snapshotRealHome(home);
    expect(compareRealHome(before, after, true)).toHaveLength(1);
    expect(compareRealHome(before, after, false)).toEqual([]);
  });

  it('a timing file created during a strict run is caught', () => {
    const home = fakeHome();
    rmSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'));
    const before = snapshotRealHome(home);
    writeFileSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'), '{"hook":"c"}\n');
    expect(compareRealHome(before, snapshotRealHome(home), true)).toHaveLength(1);
  });

  it('strict mode is on in CI and on request, off otherwise', () => {
    expect(isStrict({ GITHUB_ACTIONS: 'true' })).toBe(true);
    expect(isStrict({ ORK_HOME_GUARD: 'strict' })).toBe(true);
    expect(isStrict({})).toBe(false);
  });
});
