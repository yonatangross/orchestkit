// Holds the outcomes lock while a recorder command runs, so a test can see that the command waits for it.
//   node outcome-recorder-lock-race.mjs <analytics dir> <outcomes.mjs> <command args...>
// Prints one JSON line: what the files looked like while the lock was held, and after it was released.
// Not part of the shipped plugin.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [analytics, script, ...args] = process.argv.slice(2);
const lock = join(analytics, "outcomes.lock");
const rows = () => {
  const file = join(analytics, "skill-outcomes.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
};
const share = () => {
  try {
    return JSON.parse(readFileSync(join(analytics, "outcomes-setting.json"), "utf8")).share;
  } catch {
    return "off";
  }
};

writeFileSync(lock, "held by the test\n");
const child = spawn(process.execPath, [script, ...args], {
  timeout: 30000, killSignal: "SIGKILL",
  env: { ...process.env, ORK_ANALYTICS_DIR: analytics },
  stdio: ["ignore", "pipe", "pipe"],
});
let stdout = "";
child.stdout.on("data", (chunk) => { stdout += chunk; });
child.stderr.pipe(process.stderr);
// Exit can precede the last stdout chunk.
const done = new Promise((resolve) => child.on("close", resolve));
await new Promise((resolve) => setTimeout(resolve, 700));
// Optional action while the lock is held: switch the setting off WITHOUT adding a withdrawn receipt, the state a
// withdrawal leaves when its receipt write failed. A recorder that read the setting before taking the lock would
// still store a row; one that re-reads inside the lock stores nothing.
if (process.env.ORK_TEST_RACE_ACTION === "setting-off-no-receipt") {
  writeFileSync(join(analytics, "outcomes-setting.json"), `${JSON.stringify({ share: "off" })}\n`);
}
const held = { rowsWhileHeld: rows(), settingWhileHeld: share(), exitedWhileHeld: child.exitCode !== null };
unlinkSync(lock);
const code = await done;
if (code === null) throw new Error(`Lock command stopped by ${child.signalCode} (30s limit)\n${stdout}`);
console.log(JSON.stringify({ ...held, code, rowsAfter: rows(), settingAfter: share(), lockLeft: existsSync(lock), stdout }));
