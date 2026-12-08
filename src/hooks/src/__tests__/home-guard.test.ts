/**
 * The home dir guard (helpers/home-guard.ts, vitest.setup.ts) against planted violations.
 * Every violation has a clean control next to it, so a guard that always says "clean" or always
 * says "dirty" fails here. Enforces the claims in helpers/home-guard.ts.
 */
import { describe, expect, it, afterAll } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareRealHome, isStrict, realHomeFor, snapshotRealHome } from './helpers/home-guard.js';

const made: string[] = [];
function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'ork-guard-fake-home-'));
  made.push(home);
  mkdirSync(join(home, '.claude', 'analytics'), { recursive: true });
  writeFileSync(join(home, '.claude', 'hook-overrides.json'), '{"disabled":[]}\n');
  writeFileSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'), '{"hook":"a"}\n');
  writeFileSync(join(home, '.claude', 'settings.json'), '{}\n');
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
    for (const strict of [true, false]) {
      expect(compareRealHome(snapshotRealHome(home, strict), snapshotRealHome(home, strict))).toEqual([]);
    }
  });

  it('a changed hook-overrides.json is caught, in any mode', () => {
    for (const strict of [true, false]) {
      const home = fakeHome();
      const before = snapshotRealHome(home, strict);
      writeFileSync(join(home, '.claude', 'hook-overrides.json'), '{"disabled":["x"]}\n');
      expect(compareRealHome(before, snapshotRealHome(home, strict))).toContain('~/.claude/hook-overrides.json changed during the run');
    }
  });

  it('an overrides file created during the run is caught', () => {
    const home = fakeHome();
    rmSync(join(home, '.claude', 'hook-overrides.json'));
    const before = snapshotRealHome(home, false);
    writeFileSync(join(home, '.claude', 'hook-overrides.json'), '{}\n');
    expect(compareRealHome(before, snapshotRealHome(home, false))).toHaveLength(1);
  });

  it('appended timing rows fail in strict mode and are tolerated otherwise (live sessions write there)', () => {
    const home = fakeHome();
    const strictBefore = snapshotRealHome(home, true);
    const localBefore = snapshotRealHome(home, false);
    appendFileSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'), '{"hook":"b"}\n');
    expect(compareRealHome(strictBefore, snapshotRealHome(home, true))).toEqual(['~/.claude/analytics/hook-timing.jsonl went from 13 to 26 bytes']);
    expect(compareRealHome(localBefore, snapshotRealHome(home, false))).toEqual([]);
  });

  it('strict mode sees any file under ~/.claude: a rewritten settings.json, a new agent-usage.jsonl, a removed file', () => {
    const home = fakeHome();
    const before = snapshotRealHome(home, true);
    writeFileSync(join(home, '.claude', 'settings.json'), '{"x":1}\n');
    writeFileSync(join(home, '.claude', 'analytics', 'agent-usage.jsonl'), '{}\n');
    rmSync(join(home, '.claude', 'analytics', 'hook-timing.jsonl'));
    expect(compareRealHome(before, snapshotRealHome(home, true))).toEqual([
      '~/.claude/analytics/agent-usage.jsonl was created (3 bytes)',
      '~/.claude/analytics/hook-timing.jsonl was removed',
      '~/.claude/settings.json went from 3 to 8 bytes',
    ]);
  });

  it('strict mode is on in CI and on request, off otherwise', () => {
    expect(isStrict({ GITHUB_ACTIONS: 'true' })).toBe(true);
    expect(isStrict({ ORK_HOME_GUARD: 'strict' })).toBe(true);
    expect(isStrict({})).toBe(false);
  });

  it('ORK_VITEST_REAL_HOME aims the guard locally, and is ignored on a CI runner', () => {
    expect(realHomeFor({ ORK_VITEST_REAL_HOME: '/scratch' }, '/real')).toBe('/scratch');
    expect(realHomeFor({}, '/real')).toBe('/real');
    expect(realHomeFor({ GITHUB_ACTIONS: 'true', ORK_VITEST_REAL_HOME: '/scratch' }, '/real')).toBe('/real');
  });
});
