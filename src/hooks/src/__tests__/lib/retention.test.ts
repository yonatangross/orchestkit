/**
 * bin/retention.mjs, called directly: sweep() anchors every directory it deletes from. The runner path also checks the
 * state directory before claiming the sweep, so only a direct call shows sweep()'s own check.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweep } from '../../../bin/retention.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('bin/retention sweep()', () => {
  it.each(['.claude', 'state', 'orchestkit', 'headroom'])('deletes nothing through a symlinked %s directory', (linked) => {
    const root = mkdtempSync(join(tmpdir(), 'ork-sweep-'));
    roots.push(root);
    const home = join(root, 'home');
    const elsewhere = join(root, 'elsewhere');
    const parts = ['.claude', 'state', 'orchestkit', 'headroom'];
    const at = parts.indexOf(linked);
    // The real tree lives outside the home; one level of the home's path is a link into it.
    const target = join(elsewhere, ...parts.slice(0, at + 1));
    mkdirSync(join(elsewhere, ...parts), { recursive: true });
    const file = join(elsewhere, ...parts, 'abcdefabcdef.txt');
    writeFileSync(file, 'not ours to delete');
    const old = new Date(Date.now() - 30 * 24 * 3_600_000);
    utimesSync(file, old, old);
    mkdirSync(join(home, ...parts.slice(0, at)), { recursive: true });
    symlinkSync(target, join(home, ...parts.slice(0, at + 1)));

    sweep({ home, tmpDirs: [] });

    expect(existsSync(file)).toBe(true);
  });
});
