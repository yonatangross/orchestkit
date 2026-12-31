import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

test('CDN fallback reads Windows line ends, a nested list and the end mark inside a text', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-cdn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'compositions-data.ts');
  const row = { id: 'tricky', tags: [['a'], ['b']], note: 'ends with ];', videoCdn: 'https://example.org/a.mp4' };
  const text = `// Generated module\nexport const COMPOSITIONS: Composition[] = ${JSON.stringify([row], null, 2)};\n`;
  fs.writeFileSync(file, text.replaceAll('\n', '\r\n'));
  assert.equal(loadExistingCdnValues(file).tricky?.videoCdn, row.videoCdn);
});

test('the plugin build stops and says why when the docs generator fails', (t) => {
  const script = fs.readFileSync(new URL('../../scripts/build-plugins.sh', import.meta.url), 'utf8');
  const step = script.match(/if \[\[ -f "\$SCRIPT_DIR\/generate-docs-data\.js" \]\]; then\n[\s\S]*?\nfi\n/);
  assert.ok(step, 'build-plugins.sh has no docs generator step');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-step-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (code) => {
    fs.writeFileSync(path.join(dir, 'generate-docs-data.js'), code);
    return spawnSync('bash', ['-c', `set -euo pipefail\nSCRIPT_DIR=$1 YELLOW= NC=\n${step[0]}\necho REACHED`, '_', dir], { encoding: 'utf8' });
  };
  const good = run('');
  assert.equal(good.status, 0);
  assert.match(good.stdout, /REACHED/);
  const bad = run("console.error('Invalid COMPOSITIONS JSON'); process.exit(3);");
  assert.notEqual(bad.status, 0);
  assert.doesNotMatch(bad.stdout, /REACHED/);
  assert.match(bad.stderr, /Invalid COMPOSITIONS JSON/);
});
