// One temp folder for a node test that makes many, removed when the test ends or is stopped.
// scripts/ci/in-own-temp.mjs does this for every test the runner starts; this keeps a test clean
// when it is run directly with `node <file>`.
import { mkdtempSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import path from 'node:path';

export function ownTemp(prefix) {
  const made = mkdtempSync(path.join(tmpdir(), prefix));
  process.on('exit', () => {
    try {
      rmSync(made, { recursive: true, force: true, maxRetries: 5 });
    } catch (err) {
      console.error(`own-temp: could not remove ${made}: ${err.message}`); // the test keeps its status
    }
  });
  // Node runs no exit handler for a signal nobody listens to.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(signal, () => process.exit(128 + constants.signals[signal]));
  }
  return made;
}
