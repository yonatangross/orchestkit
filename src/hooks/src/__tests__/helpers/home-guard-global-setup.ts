/**
 * Vitest global setup: fail the run if any test touched the real ~/.claude.
 * See home-guard.ts for the rules and why. It lives under __tests__ so the plugin build excludes it
 * and tsconfig.test.json (rootDir src) can type-check it with its self-test. ORK_VITEST_REAL_HOME
 * overrides which directory counts as "real" locally (the self-test in
 * src/__tests__/home-guard.test.ts and the plant proof use it); CI ignores it.
 */
import type { TestProject } from 'vitest/node';
import { homedir } from 'node:os';
import { compareRealHome, isStrict, realHomeFor, snapshotRealHome } from './home-guard.js';

export default function setup(project: TestProject): () => void {
  // Use the resolved run mode, including CLI overrides. Workers inherit it.
  process.env.ORK_VITEST_COVERAGE = project.globalConfig.coverage.enabled ? '1' : '0';
  // Taken here, in the main process, before any test file moves HOME.
  const strict = isStrict(process.env);
  const realHome = realHomeFor(process.env, homedir());
  const before = snapshotRealHome(realHome, strict);
  // Workers inherit this, so a test can find the real dir to check that it was NOT touched.
  process.env.ORK_VITEST_REAL_HOME = realHome;
  return () => {
    const problems = compareRealHome(before, snapshotRealHome(realHome, strict));
    if (problems.length > 0) {
      const shown = problems.slice(0, 10).join('\n  ');
      const more = problems.length > 10 ? `\n  ... and ${problems.length - 10} more` : '';
      throw new Error(`a test touched the real home dir (${realHome}):\n  ${shown}${more}\nTests must stay inside their temp dirs: vitest.setup.ts already points HOME at one per test file, so the path was reached some other way.`);
    }
  };
}
