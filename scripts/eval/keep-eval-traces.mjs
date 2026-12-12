#!/usr/bin/env node
// Copy each run's trace.jsonl out of its --keep-temp sandbox into <outDir>/traces,
// then delete the sandbox. Offline. A sandbox is deleted only when its trace was
// copied and its path has the runner's own shape (/tmp/e-XXXXXX); anything else is
// left in place and named, because it may hold a copy of the login.
//
// Usage: node scripts/eval/keep-eval-traces.mjs <outDir>
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { keptTrace } from "../lib/eval-case-meta.mjs";

const outDir = process.argv[2];
const runJson = join(outDir ?? "", "run.json");
if (!outDir || !existsSync(runJson)) {
  console.error(`no run.json in ${outDir}; sandboxes of this run, if any, are still under /tmp/e-*`);
  process.exit(1);
}
// A parse or copy error can quote the file it failed on: print a code instead.
process.on("uncaughtException", () => { console.error("keep-eval-traces: failed; sandboxes may be left under /tmp/e-*"); process.exit(1); });
mkdirSync(join(outDir, "traces"), { recursive: true });
let kept = 0;
const left = [];
for (const c of JSON.parse(readFileSync(runJson, "utf8")).cases) {
  for (const [arm, runs] of Object.entries(c.arms ?? {})) {
    (runs ?? []).forEach((r, i) => {
      if (!r.tracePath) return;
      const sandbox = dirname(dirname(r.tracePath));
      if (!existsSync(r.tracePath)) { if (existsSync(sandbox)) left.push(sandbox); return; }
      copyFileSync(r.tracePath, keptTrace(outDir, c.name, arm, i + 1));
      kept++;
      if (/^(\/private)?\/tmp\/e-[A-Za-z0-9]{6}$/.test(sandbox) && !lstatSync(sandbox).isSymbolicLink()) rmSync(sandbox, { recursive: true, force: true });
      else left.push(sandbox);
    });
  }
}
console.log(`traces kept: ${kept}`);
if (left.length) console.error(`sandboxes NOT deleted, check them by hand:\n  ${[...new Set(left)].join("\n  ")}`);
