/**
 * Vitest global setup: fail the run if any test touched the real ~/.claude.
 * See vitest.home-guard.ts for the rules and why. ORK_VITEST_REAL_HOME overrides which directory
 * counts as "real" (the self-test in src/__tests__/home-guard.test.ts and the plant proof use it).
 */
import { homedir } from 'node:os';
import { compareRealHome, isStrict, snapshotRealHome } from './vitest.home-guard.js';

export default function setup(): () => void {
  // Taken here, in the main process, before any test file moves HOME.
  const realHome = process.env.ORK_VITEST_REAL_HOME || homedir();
  const before = snapshotRealHome(realHome);
  // Workers inherit this, so a test can find the real dir to check that it was NOT touched.
  process.env.ORK_VITEST_REAL_HOME = realHome;
  return () => {
    const problems = compareRealHome(before, snapshotRealHome(realHome), isStrict(process.env));
    if (problems.length > 0) {
      throw new Error(`a test touched the real home dir (${realHome}):\n  ${problems.join('\n  ')}\nTests must stay inside their temp dirs: vitest.setup.ts already points HOME at one per test file, so the path was reached some other way.`);
    }
  };
}
