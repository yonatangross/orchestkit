// Two waiters meet the same stale outcomes.lock (its owner process is gone). The slow one pauses between its stale
// verdict and its unlink; the fast one breaks the lock, takes it and holds it. Before #5699 the slow waiter then
// removed the lock the fast one held, and both ran inside the lock at once.
//   node outcome-recorder-stale-break.mjs drive <analytics dir>
// Prints one JSON line: whether the two critical sections overlapped, and each waiter's exit code.
// Not part of the shipped plugin.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [mode, dir, role] = process.argv.slice(2);
const self = fileURLToPath(import.meta.url);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (mode === "waiter") {
  const { withLock } = await import(process.env.OUTCOMES_SCRIPT);
  const log = join(dir, "sections.log");
  const pause = role === "slow" ? 800 : 0;
  const hold = role === "slow" ? 100 : 1500;
  withLock(dir, () => {
    appendFileSync(log, `enter ${role} ${Date.now()}\n`);
    sleep(hold);
    appendFileSync(log, `exit ${role} ${Date.now()}\n`);
  }, { beforeBreak: () => sleep(pause) });
  process.exit(0);
}

if (mode === "drive") {
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(dir, "outcomes.lock"), `${dead}:gone\n`);
  const env = { ...process.env, ORK_OUTCOMES_LOCK_WAIT_MS: "8000" };
  const start = (name) => {
    const child = spawn(process.execPath, [self, "waiter", dir, name], { env, stdio: "inherit" });
    return new Promise((resolve) => child.on("exit", resolve));
  };
  const slow = start("slow");
  await new Promise((resolve) => setTimeout(resolve, 250));
  const fast = start("fast");
  const codes = await Promise.all([slow, fast]);
  const spans = {};
  for (const line of readFileSync(join(dir, "sections.log"), "utf8").split("\n").filter(Boolean)) {
    const [edge, name, at] = line.split(" ");
    spans[name] = { ...spans[name], [edge]: Number(at) };
  }
  const { slow: a, fast: b } = spans;
  const overlap = Boolean(a && b && a.enter < b.exit && b.enter < a.exit);
  console.log(JSON.stringify({ overlap, codes, sections: Object.keys(spans).length }));
}
