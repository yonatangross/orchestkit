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
  test(`${script} runs through directory and file links and stays silent on import`, (t) => {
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

    symlinkSync(join(scripts, script), join(cwd, script), 'file');
    for (const path of [join(scripts, script), join(linked, script), `./${script}`]) {
      const output = execFileSync(process.execPath, [path, verb], options);
      assert.ok(output.includes(marker), path);
    }

    writeFileSync(join(cwd, 'importer.mjs'), `import './${script}';`);
    assert.equal(execFileSync(process.execPath, ['importer.mjs', verb], options), '');
  });
}
