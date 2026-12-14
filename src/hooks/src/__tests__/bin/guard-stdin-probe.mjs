// The test starts this entry directly. No runtime switch can shorten a deadline.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const mode = process.argv[3];
if (mode === 'file-error') {
  const read = fs.readSync;
  fs.readSync = (fd, ...args) => {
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
  // Pause the child event loop across the first timer. Neither timer is shortened.
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (fn.name === 'onStdinTimeout') {
      process.stderr.write(`stdin timer ${ms}\n`);
      process.stdin.once('resume', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms + 50));
    }
    if (fn.name === 'onStdinGraceExpired') process.stderr.write(`stdin grace ${ms}\n`);
    return schedule(fn, ms, ...args);
  };
}
await import('../../../../../tests/hooks/run-hook-with-dist.mjs');
