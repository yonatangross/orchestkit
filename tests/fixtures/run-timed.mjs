// Always execute, including when the checkout or this entry point is a symlink.
import { timedChild } from './timed-child.mjs';

const [, , seconds, label, command, ...args] = process.argv;
try {
  const { status } = await timedChild(command, args, { stdio: 'inherit' }, Number(seconds) * 1000);
  process.exitCode = status ?? 1;
} catch (err) {
  console.error(`FAIL: ${label}: ${err.message}`);
  process.exitCode = err.code === 'ENOENT' ? 127 : err.code === 'ETIMEDOUT' ? 124 : 1;
}
