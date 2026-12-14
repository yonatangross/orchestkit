// The test starts this entry directly. No runtime switch can shorten a deadline.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const mode = process.argv[3];
if (mode === 'file-error') {
  const read = fs.readSync;
  fs.readSync = function (fd, ...args) {
    if (fd === 0) throw new Error('stdin read failed');
    return read(fd, ...args);
  };
  syncBuiltinESMExports();
} else if (mode === 'pipe-error') {
  process.stdin.once('resume', () => process.stdin.destroy(new Error('stdin read failed')));
} else if (mode === 'ready') {
  // Anchor the parent's delay to the read, even on a machine with slow startup.
  process.stdin.once('resume', () => process.stderr.write('stdin ready\n'));
} else if (mode === 'deadline') {
  // Observe the actual timer the runner arms, independent of machine load.
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = function (fn, ms, ...args) {
    if (fn.name === 'onStdinTimeout') process.stderr.write('stdin timer ' + ms + '\n');
    return schedule(fn, ms, ...args);
  };
}
await import('../../../bin/run-hook.mjs');
