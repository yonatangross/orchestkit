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
//   - TMPDIR points at the new folder. ORK_OWN_TEMP names it too, so test-helpers.sh can tell
//     that the test already runs inside one. The name is short: a unix socket path has a limit
//     of about 104 bytes on macOS.
//   - The exit status is the command's own (128 + n when a signal ended it). A cleanup that
//     fails says so on stderr and does not change the status.
//   - TERM, INT and HUP stop the command and what it started, whether the signal went to the
//     whole group or to this process alone. The folder goes last, and then this process ends by
//     the same signal, so a caller sees a stopped run and not a result.
//   - Only the exact folder made here is removed, never a pattern.
//
// Not covered: KILL, a path written as a literal /tmp/..., and a background process that ignores
// INT (a shell starts it that way) and lost its parent before the listing; it keeps running.
//
// Node and not bash: bash 3.2 (macOS) starts a background child with INT ignored, and a
// foreground child would hold back a TERM until it ends.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True only for a real folder directly under parent with the name mkdtemp gives it here. */
export function isOwn(folder, parent) {
  if (!folder || !parent || path.dirname(folder) !== parent || !/^ork\.[A-Za-z0-9]{6}$/.test(path.basename(folder))) return false;
  const stat = lstatSync(folder, { throwIfNoEntry: false });
  return stat !== undefined && stat.isDirectory();
}

function makeWritable(folder) {
  chmodSync(folder, 0o700);
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) makeWritable(path.join(folder, entry.name));
  }
}

/** Remove the folder this process made. Returns false when it refused or could not. */
export function removeOwn(folder, parent) {
  if (!isOwn(folder, parent)) return false;
  const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
  try {
    rmSync(folder, options);
  } catch {
    // A fixture may hold a read-only folder.
    try {
      makeWritable(folder);
      rmSync(folder, options);
    } catch (err) {
      console.error(`in-own-temp: could not remove ${folder}: ${err.message}`);
      return false;
    }
  }
  return true;
}

/** Every process started below pid, from one ps listing. Empty when ps cannot run. */
function descendants(pid) {
  let listing;
  try {
    listing = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return [];
  }
  const children = new Map();
  for (const line of listing.trim().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const found = [];
  const queue = [pid];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()) ?? []) {
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

function send(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false; // already gone
  }
}

async function allGone(pids, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    if (!pids.some((pid) => send(pid, 0))) return true;
  }
  return false;
}

async function main([command, ...args]) {
  if (!command) {
    console.error('Usage: in-own-temp.mjs <command> [args...]');
    process.exit(64);
  }
  const parent = tmpdir();
  let own = '';
  let child;
  let stopping = false;

  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    if (child?.pid) {
      // Listed before anything is stopped: an orphan no longer shows whose child it was.
      const pids = [child.pid, ...descendants(child.pid)];
      // A signal to the whole group has reached them already; give them time to clean up.
      if (!(await allGone(pids, 500))) {
        pids.forEach((pid) => send(pid, signal));
        if (!(await allGone(pids, 5000))) {
          pids.forEach((pid) => send(pid, 'SIGKILL'));
          await allGone(pids, 1000);
        }
      }
    }
    removeOwn(own, parent);
    for (const name of SIGNALS) process.removeAllListeners(name);
    process.kill(process.pid, signal);
  };
  for (const signal of SIGNALS) process.on(signal, () => stop(signal));

  try {
    own = mkdtempSync(path.join(parent, 'ork.'));
  } catch (err) {
    console.error(`in-own-temp: cannot create a temp folder in ${parent}; the command was not run. ${err.message}`);
    process.exit(73);
  }

  child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, TMPDIR: own, ORK_OWN_TEMP: own } });
  child.on('error', (err) => {
    console.error(`in-own-temp: cannot run ${command}: ${err.message}`);
    removeOwn(own, parent);
    process.exit(127);
  });
  child.on('exit', async (code, signal) => {
    // A group signal can end the child before our own handler has run.
    if (signal) await sleep(50);
    if (stopping) return;
    removeOwn(own, parent);
    process.exit(code ?? 128 + constants.signals[signal]);
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
