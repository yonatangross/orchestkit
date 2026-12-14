import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const private401 = 'error: GET https://npm.pkg.github.com/download/@yonatan-hq/analytics/1.2.0/x - 401';
const preview = { VERCEL_ENV: 'preview' };
const actions = { CI: 'true', GITHUB_ACTIONS: 'true' };
const local = { ORK_DOCS_LOCAL: '1' };

for (const [name, env, message, firstExit, swap, fallbackExit = 0] of [
  ['registry success in production', { VERCEL_ENV: 'production' }, '', 0, false],
  ['preview', preview, private401, 1, true],
  ['development', { VERCEL_ENV: 'development' }, private401, 1, true],
  ['GitHub Actions', actions, private401, 1, true],
  ['local opt-in', local, private401, 1, true],
  ['unidentified environment', {}, private401, 7, false],
  ['unidentified CI', { CI: 'true', ...local }, private401, 7, false],
  ['unknown Vercel environment', { ...actions, VERCEL_ENV: 'other' }, private401, 7, false],
  ['production overrides opt-ins', { ...local, ...actions, VERCEL_ENV: 'production' }, private401, 7, false],
  ['production node build', { ...local, NODE_ENV: 'production' }, private401, 7, false],
  ['public registry', preview, private401.replace('npm.pkg.github.com', 'registry.npmjs.org'), 3, false],
  ['other private package', actions, private401.replace('analytics/', 'analytics-extra/'), 3, false],
  ['unscoped auth error', preview, 'E401 Unauthorized', 3, false],
  ['different lines', preview, private401.replace(' - 401', '\nerror: GET https://registry.npmjs.org/x - 401'), 3, false],
  ['4010 is not a 401', preview, private401 + '0', 1, false],
  ['non-auth failure', local, 'network error', 42, false],
  ['empty failure output', local, '', 42, false],
  ['fallback failure', preview, private401, 1, true, 17],
]) {
  test(name, () => {
    const dir = mkdtempSync(join(tmpdir(), 'docs-install-'));
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'bin'));
      copyFileSync(new URL('../../docs/site/scripts/install-deps.sh', import.meta.url), join(dir, 'scripts/install-deps.sh'));
      for (const file of ['package.json', 'bun.lock']) writeFileSync(join(dir, file), '{}\n');
      // install-deps.sh starts the Bun once (--version) before installing.
      writeFileSync(join(dir, 'bin/bun'), `#!/usr/bin/env bash
[[ "$1" == --version ]] && { echo 1.4.5; exit 0; }
echo "$*" >> calls
if [[ ! -f attempted ]]; then
  touch attempted
  echo '${message}'
  exit ${firstExit}
fi
echo mutated > package.json
echo mutated > bun.lock
[[ "$1" == pm ]] && exit 0
exit ${fallbackExit}
`, { mode: 0o755 });
      const result = spawnSync('bash', [join(dir, 'scripts/install-deps.sh')], {
        env: { ...env, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
        encoding: 'utf8',
      });
      assert.equal(result.status, swap ? fallbackExit : firstExit, result.stdout + result.stderr);
      for (const file of ['package.json', 'bun.lock']) assert.equal(readFileSync(join(dir, file), 'utf8'), '{}\n');
      const calls = readFileSync(join(dir, 'calls'), 'utf8');
      assert.equal(calls.includes('pkg set'), swap);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
