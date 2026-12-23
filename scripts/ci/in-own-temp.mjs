#!/usr/bin/env node
// Run one command with its own temp folder, and remove that folder afterwards.
//
// Usage: node scripts/ci/in-own-temp.mjs <command> [args...]
//   node scripts/ci/in-own-temp.mjs node tests/unit/test-something.mjs
//
// Why: a shell keeps one EXIT trap. A test that sets its own replaces the one it got from
// tests/fixtures/test-helpers.sh, and a stopped node test runs no cleanup at all. A parent
// process that owns the folder is not affected by what the test does.
//
// Contract:
//   - TMPDIR points at the new folder.
//   - The exit status is the command's own (128 + n when a signal ended it). A cleanup that
//     fails or refuses says so on stderr and does not change the status.
//   - The command runs in a process group of its own. TERM, INT (Ctrl-C) and HUP are passed to
//     that group. What is still in it 5 s later, or half a second after the command ended, gets
//     KILL. Then the folder goes, and this process ends by the same signal, so a caller sees a
//     stopped run and not a result.
//   - Only the folder made here is removed, recognised by device and inode, never by its name.
//
// Not covered: a KILL of this process stops the command but leaves the folder; a path written as
// a literal /tmp/...; and a process that left the group. It cannot be proven to be ours.
//
// This file always runs its command. It exports nothing and never asks how it was started: a
// wrong answer to that question would be a test that passes without running.
import { spawn } from 'node:child_process';
import { constants, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeOwn, removeOwn } from './own-temp-folder.mjs';

const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const command = process.argv.slice(2);
if (command.length === 0) {
  console.error('Usage: in-own-temp.mjs <command> [args...]');
  process.exit(64);
}

let own;
let leader;
let ended; // resolves with the leader's report
let gone; // resolves when the leader itself has ended
let stopping = false;

function signalGroup(signal) {
  // Not reaped yet, so the group number is still ours.
  if (!leader?.pid || leader.exitCode !== null || leader.signalCode !== null) return;
  try {
    process.kill(-leader.pid, signal);
  } catch {
    // silent: everything in the group has ended already
  }
}

async function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (leader) {
    signalGroup(signal);
    const inTime = await Promise.race([ended.then(() => true), sleep(5000)]);
    if (!inTime) console.error('in-own-temp: the command did not stop within 5 s; its process group gets KILL');
    else await sleep(500);
    signalGroup('SIGKILL');
    await Promise.race([gone, sleep(2000)]);
  }
  if (own) removeOwn(own);
  for (const name of SIGNALS) process.removeAllListeners(name);
  process.kill(process.pid, signal);
}
for (const signal of SIGNALS) process.on(signal, () => stop(signal));

try {
  own = makeOwn(tmpdir());
} catch (err) {
  console.error(`in-own-temp: cannot create a temp folder in ${tmpdir()}; the command was not run. ${err.message}`);
  process.exit(73);
}

leader = spawn(process.execPath, [fileURLToPath(new URL('own-temp-leader.mjs', import.meta.url)), ...command], {
  detached: true,
  stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  env: { ...process.env, TMPDIR: own.shown },
});
gone = new Promise((resolve) => {
  leader.on('exit', resolve);
  leader.on('error', resolve);
});
// No report means that the command may not have run: never a pass.
ended = Promise.race([new Promise((resolve) => leader.once('message', resolve)), gone.then(() => sleep(100)).then(() => ({ error: 'its leader ended without a report' }))]);

const { code, signal, error } = await ended;
if (!stopping) {
  if (error) console.error(`in-own-temp: cannot run ${command[0]}: ${error}`);
  // The leader alone: what the command left running in the background is not ours to stop.
  leader.kill('SIGKILL');
  await gone;
}
if (!stopping) {
  removeOwn(own);
  process.exit(error ? 127 : (code ?? 128 + constants.signals[signal]));
}
