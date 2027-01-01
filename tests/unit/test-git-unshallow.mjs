import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ownTemp } from "../fixtures/own-temp.mjs";

test("stalled fetches release the lock and stop helpers before falling back", { skip: process.platform === "win32" }, async () => {
  const cwd = ownTemp("ork-unshallow-");
  const source = readFileSync(new URL("../../docs/site/scripts/git-unshallow.mjs", import.meta.url), "utf8");
  writeFileSync(join(cwd, "check.mjs"), source.replace("240_000", "2000"));
  writeFileSync(join(cwd, "git"), `#!/bin/bash
if [ "$1" = rev-parse ]; then echo true; exit 0; fi
test ! -e shallow.lock || exit 2
echo "$4" >> attempts
trap 'mv shallow.lock released; exit 1' TERM
: > shallow.lock
# Simulate a transport that ignores TERM and inherits the stderr pipe.
(trap '' TERM; for i in {1..400}; do echo x >> beats; sleep 0.05; done) &
if [ -f cancel ]; then kill -TERM "$PPID"; fi
wait
`, { mode: 0o755 });
  const run = () => spawnSync(process.execPath, ["check.mjs"], {
    cwd, env: { PATH: cwd + ":/bin:/usr/bin" }, encoding: "utf8", timeout: 20000,
  });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(join(cwd, "attempts"), "utf8").trim().split("\n"),
    ["origin", "https://github.com/yonatangross/orchestkit.git"]);
  assert.equal(result.stderr.match(/timed out/g)?.length, 2);
  assert.match(result.stderr, /clone is still shallow/);
  writeFileSync(join(cwd, "cancel"), "");
  const cancelled = run();
  assert.equal(cancelled.status, 143, cancelled.stderr);
  assert.deepEqual(readFileSync(join(cwd, "attempts"), "utf8").trim().split("\n").slice(2), ["origin"]);
  assert.throws(() => statSync(join(cwd, "shallow.lock")), { code: "ENOENT" });
  const beats = () => statSync(join(cwd, "beats")).size;
  const count = beats();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(beats(), count);
});
