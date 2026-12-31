import { spawn } from 'node:child_process';

const active = new Set();
const signals = new Map(Object.entries({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }).map(([signal, code]) => [
  signal, () => {
    for (const stop of active) stop();
    process.exit(code);
  },
]));

// Local API calls normally finish in seconds. Allow a minute on shared runners.
export function timedChild(command, args, options, ms = 60_000) {
  return new Promise((resolve, reject) => {
    if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647) throw new Error('Invalid child deadline');
    const group = process.platform !== 'win32';
    const child = spawn(command, args, { ...options, detached: group });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', chunk => { out += chunk; });
    }
    function stop() {
      // A grandchild may still hold the pipes after its parent exits.
      try {
        if (group) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch (err) {
        if (err.code !== 'ESRCH') out += '\n' + err.message;
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
    active.add(stop);
    if (active.size === 1) {
      for (const [signal, handler] of signals) process.once(signal, handler);
    }
    const timer = setTimeout(() => {
      stop();
      reject(Object.assign(new Error(`Timed out after ${ms} ms\n${out}`), { code: 'ETIMEDOUT' }));
    }, ms);
    function cleanup() {
      clearTimeout(timer);
      if (active.delete(stop) && !active.size) {
        for (const [signal, handler] of signals) process.off(signal, handler);
      }
    }
    child.once('error', err => { cleanup(); reject(err); });
    child.once('close', status => { cleanup(); resolve({ status, out }); });
  });
}
