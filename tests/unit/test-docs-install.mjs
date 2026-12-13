import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

for (const [name, firstExit, message, production, fallbackExit, expected] of [
  ['registry success', 0, '', false, 0, 0],
  ['auth fallback', 1, 'E401', false, 0, 0],
  ['bun 401 fallback', 1, 'error: GET https://npm.pkg.github.com/download/@yonatan-hq/analytics/1.2.0/x - 401', false, 0, 0],
  ['bun 401 in production', 1, 'error: GET https://npm.pkg.github.com/download/@yonatan-hq/analytics/1.2.0/x - 401', true, 0, 1],
  ['4010 is not a 401', 1, 'error: GET https://registry.npmjs.org/x - 4010', false, 0, 1],
  ['production refuses stub', 1, '401 Unauthorized', true, 0, 1],
  ['non-auth failure', 42, 'network error', false, 0, 42],
  ['empty failure output', 42, '', false, 0, 42],
  ['fallback failure', 1, 'unauthenticated', false, 17, 17],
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
exit ${fallbackExit}
`, { mode: 0o755 });
      const result = spawnSync('bash', [join(dir, 'scripts/install-deps.sh')], {
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, VERCEL_ENV: production ? 'production' : '' },
        encoding: 'utf8',
      });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      for (const file of ['package.json', 'bun.lock']) assert.equal(readFileSync(join(dir, file), 'utf8'), '{}\n');
      const calls = readFileSync(join(dir, 'calls'), 'utf8');
      assert.equal(calls.includes('pkg set'), firstExit !== 0 && !production && /E401|unauthenticated| - 401$/.test(message));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
