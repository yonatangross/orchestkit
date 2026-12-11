#!/usr/bin/env node
// The Jev replay was removed from route-check.mjs. An old invocation that still
// passes --jev must be refused: falling through to the regex ratchet would print
// a pass for an evaluation that never ran.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../..', 'scripts/eval/route-check.mjs');
let fail = 0;
const check = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}: ${label}`);
  if (!cond) fail = 1;
};

for (const args of [['--jev'], ['--jev', '--check'], ['--check', '--jev']]) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  check(r.status === 2, `${args.join(' ')} exits 2 (got ${r.status})`);
  check(out.includes('--jev was removed'), `${args.join(' ')} says it was removed`);
}
// control: the ratchet itself still runs
const ok = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
check(ok.status === 0, `--check alone still passes (got ${ok.status})`);
process.exit(fail);
