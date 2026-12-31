// Races on outcomes.lock, reproduced with the withLock test seams (#5699). Each waiter is its own process; a seam
// pauses it at the exact point a review found unsafe, while another waiter runs through.
//   node outcome-recorder-stale-break.mjs drive <analytics dir> <scenario>
// Scenarios:
//   judge-pause   a dead owner's lock; the slow waiter pauses after judging it stale, the fast one breaks it, takes
//                 the lock and holds it. Before the fix the slow one then removed the fast one's lock.
//   break-pause   the slow waiter pauses while it holds the breaker, just before the unlink; the fast one must wait.
//   link-pause    no lock yet; the slow waiter pauses with its record written but not linked into place (the old
//                 empty-lock window), the fast one takes the lock. The slow one must not enter beside it.
//   dead-breaker  a dead owner's lock and a breaker for it left by a breaker that died too; one waiter must get in.
//   swarm         four waiters meet one dead owner's lock, each pausing at random in every seam.
// Prints one JSON line: the most waiters inside the lock at once, how many sections ran, the exit codes, and any
// outcomes.lock* file left behind. Not part of the shipped plugin.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [mode, dir, arg] = process.argv.slice(2);
const self = fileURLToPath(import.meta.url);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (mode === "waiter") {
  const { withLock } = await import(process.env.OUTCOMES_SCRIPT);
  const plan = JSON.parse(process.env.WAITER_PLAN);
  const log = join(dir, "sections.log");
  const wait = (ms) => (Array.isArray(ms) ? sleep(ms[0] + Math.floor(Math.random() * (ms[1] - ms[0]))) : sleep(ms ?? 0));
  withLock(dir, () => {
    appendFileSync(log, `enter ${arg}\n`);
    sleep(plan.hold ?? 100);
    appendFileSync(log, `exit ${arg}\n`);
  }, {
    afterJudge: () => wait(plan.afterJudge),
    beforeBreak: () => wait(plan.beforeBreak),
    beforeLink: () => wait(plan.beforeLink),
  });
  process.exit(0);
}

const deadPid = () => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim();
// A complete owner record as this release writes it (pid, token, start nonce, host tag, pid namespace): only a
// complete record written on this host and in this pid namespace may be judged dead.
const hostTag = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
const pidNs = (() => {
  try {
    return process.platform === "linux" ? /^pid:\[(\d+)\]$/.exec(readlinkSync("/proc/self/ns/pid"))?.[1] ?? "-" : "-";
  } catch {
    return "-";
  }
})();
const record = (pid, token) => `${pid}:${token}:-:${hostTag}:${pidNs}\n`;
const breakerOf = (path, content) => `${path}.break-${createHash("sha256").update(content).digest("hex").slice(0, 32)}`;

if (mode === "drive") {
  const lock = join(dir, "outcomes.lock");
  const stale = () => writeFileSync(lock, record(deadPid(), "00000000-0000-4000-8000-000000000000"));
  const waiters = [];
  switch (arg) {
    case "judge-pause":
      stale();
      waiters.push(["slow", { afterJudge: 1500, hold: 100 }, 0], ["fast", { hold: 800 }, 250]);
      break;
    case "break-pause":
      stale();
      waiters.push(["slow", { beforeBreak: 800, hold: 100 }, 0], ["fast", { hold: 1500 }, 250]);
      break;
    case "link-pause":
      waiters.push(["slow", { beforeLink: 1000, hold: 100 }, 0], ["fast", { hold: 1500 }, 250]);
      break;
    case "dead-breaker": {
      stale();
      writeFileSync(breakerOf(lock, readFileSync(lock, "utf8")), record(deadPid(), "00000000-0000-4000-8000-000000000001"));
      waiters.push(["only", { hold: 100 }, 0]);
      break;
    }
    case "swarm":
      stale();
      for (const name of ["a", "b", "c", "d"]) waiters.push([name, { afterJudge: [0, 300], beforeBreak: [0, 300], beforeLink: [0, 150], hold: 150 }, 0]);
      break;
    default:
      throw new Error(`unknown scenario ${arg}`);
  }
  const env = { ...process.env, ORK_OUTCOMES_LOCK_WAIT_MS: "10000" };
  const runs = waiters.map(([name, plan, delay]) => new Promise((resolve) => {
    setTimeout(() => {
      const child = spawn(process.execPath, [self, "waiter", dir, name], {
        env: { ...env, WAITER_PLAN: JSON.stringify(plan) }, stdio: "inherit",
        timeout: 30000, killSignal: "SIGKILL",
      });
      child.on("exit", (code, signal) => {
        if (signal) console.error(`Lock waiter ${name} stopped by ${signal} (30s limit)`);
        resolve(code);
      });
    }, delay);
  }));
  const codes = await Promise.all(runs);
  if (codes.includes(null)) throw new Error(`Lock race ${arg} lost a waiter`);
  const log = join(dir, "sections.log");
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  let inside = 0;
  let most = 0;
  for (const line of lines) {
    inside += line.startsWith("enter ") ? 1 : -1;
    most = Math.max(most, inside);
  }
  const left = readdirSync(dir).filter((name) => name.startsWith("outcomes.lock"));
  console.log(JSON.stringify({ most, sections: lines.filter((line) => line.startsWith("enter ")).length, codes, left, order: lines }));
}
