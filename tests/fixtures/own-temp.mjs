// One temp folder for a node test that makes many, removed when the test ends or is stopped.
// scripts/ci/in-own-temp.mjs does this for every test the runner starts; this keeps a test clean
// when it is run directly with `node <file>`.
import { constants, tmpdir } from 'node:os';
import { makeOwn, removeOwn } from '../../scripts/ci/own-temp-folder.mjs';

export function ownTemp(prefix) {
  const own = makeOwn(tmpdir(), prefix);
  process.on('exit', () => removeOwn(own)); // a refusal or a failure prints a line, the test keeps its status
  // Node runs no exit handler for a signal nobody listens to.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(signal, () => process.exit(128 + constants.signals[signal]));
  }
  return own.shown;
}
