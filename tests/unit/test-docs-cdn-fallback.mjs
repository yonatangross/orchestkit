import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const { loadExistingCdnValues } = createRequire(import.meta.url)('../../scripts/generate-docs-data.js');

test('CDN fallback preserves data and rejects broken input without executing it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-cdn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'compositions-data.ts');
  const write = (data) => fs.writeFileSync(file, `// Generated module\nexport const COMPOSITIONS: Composition[] = ${data};\n`);
  assert.deepEqual(loadExistingCdnValues(file), {});
  const urls = { thumbnailCdn: 'https://example.org/a.png', videoCdn: 'https://example.org/a.mp4' };
  write(JSON.stringify([{ id: 'demo', ...urls }, { id: 'empty' }]));
  assert.deepEqual(loadExistingCdnValues(file), { demo: urls });

  write('[(globalThis.cdnFixtureRan = true)]');
  try {
    assert.throws(() => loadExistingCdnValues(file), /compositions-data\.ts/);
  } finally {
    const ran = globalThis.cdnFixtureRan;
    delete globalThis.cdnFixtureRan;
    assert.equal(ran, undefined, 'composition text ran as JavaScript');
  }
  fs.writeFileSync(file, 'export const COMPOSITIONS = [];\ninvalid');
  assert.throws(() => loadExistingCdnValues(file), /compositions-data\.ts/);
  fs.writeFileSync(file, 'incomplete export');
  assert.throws(() => loadExistingCdnValues(file), /compositions-data\.ts/);
  assert.throws(() => loadExistingCdnValues(dir), /EISDIR/);
});
