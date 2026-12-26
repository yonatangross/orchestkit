import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const scripts = fileURLToPath(new URL('../../src/skills/memory/scripts/', import.meta.url));
for (const [script, verb, marker] of [
  ['handoff.mjs', 'resume', 'invented handoff'],
  ['native-memory.mjs', 'load', 'invented memory'],
]) {
  test(`${script} reads the same fixture through a linked directory`, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'ork-linked-memory-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const memory = join(cwd, 'memory');
    const linked = join(cwd, '.claude');
    const options = { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd, ORK_MEMORY_DIR: memory } };
    execFileSync('git', ['init', '-q'], options);
    writeFileSync(join(cwd, '.git/ork-handoff.md'), '## note\ninvented handoff\n');
    mkdirSync(memory);
    writeFileSync(join(memory, 'MEMORY.md'), 'invented memory\n');
    symlinkSync(scripts, linked, 'dir');

    const read = (dir) => execFileSync(process.execPath, [join(dir, script), verb], options);
    for (const dir of [scripts, linked]) assert.ok(read(dir).includes(marker), dir);
  });
}
