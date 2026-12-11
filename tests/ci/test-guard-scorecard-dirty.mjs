#!/usr/bin/env node
// scripts/ci/guard-scorecard-dirty.mjs answers one question for the scorecard producer: was the tree it ran in
// exactly the commit its sha names? The producer records the answer as `dirty`, and the measured-record writer
// refuses a card that is not `dirty: false` (review of #5731, round 2 N7, round 3 S5).
//
// Unknown counts as dirty. A repository that cannot be read, a missing directory and a git failure all answer true:
// a card must never claim a clean tree it could not check.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { treeDirty } from "../../scripts/ci/guard-scorecard-dirty.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../..");

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${name}\n  ${String(error.message).split("\n").join("\n  ")}`);
  }
}

const work = mkdtempSync(join(tmpdir(), "ork-dirty-"));
let counter = 0;
function git(dir, ...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
function repo() {
  counter += 1;
  const dir = join(work, `repo-${counter}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/guard.ts"), "export const guard = 1;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

check("a clean checkout is not dirty (control for every dirty case below)", () => {
  assert.equal(treeDirty(repo()), false);
});

check("an edited tracked file is dirty", () => {
  const dir = repo();
  writeFileSync(join(dir, "src/guard.ts"), "export const guard = 2;\n");
  assert.equal(treeDirty(dir), true);
});

check("a staged change is dirty", () => {
  const dir = repo();
  writeFileSync(join(dir, "src/guard.ts"), "export const guard = 3;\n");
  git(dir, "add", "src/guard.ts");
  assert.equal(treeDirty(dir), true);
});

check("an untracked file that is not ignored is dirty", () => {
  const dir = repo();
  writeFileSync(join(dir, "src/new-guard.ts"), "export const extra = 1;\n");
  assert.equal(treeDirty(dir), true);
});

check("a deleted tracked file is dirty", () => {
  const dir = repo();
  spawnSync("rm", [join(dir, "src/guard.ts")]);
  assert.equal(treeDirty(dir), true);
});

check("an ignored node_modules symlink does not make a checkout dirty (a worktree links one in)", () => {
  const dir = repo();
  const target = join(work, "shared-node-modules");
  mkdirSync(target, { recursive: true });
  mkdirSync(join(dir, "src/hooks"), { recursive: true });
  symlinkSync(target, join(dir, "src/hooks/node_modules"));
  assert.equal(treeDirty(dir), false);
});

check("unknown is dirty: a directory that is not a repository, a missing directory and a non-directory all answer true", () => {
  const plain = join(work, "plain");
  mkdirSync(plain, { recursive: true });
  assert.equal(treeDirty(plain), true, "a directory that is not a git repository was called clean");
  assert.equal(treeDirty(join(work, "does-not-exist")), true, "a missing directory was called clean");
  const file = join(work, "a-file");
  writeFileSync(file, "x");
  assert.equal(treeDirty(file), true, "a file path was called clean");
});

check("a subdirectory of a clean checkout is not judged as a checkout of its own: unknown, so dirty", () => {
  const dir = repo();
  assert.equal(treeDirty(dir), false, "control: the root of the clean checkout reads clean");
  assert.equal(treeDirty(join(dir, "src")), true, "a subdirectory was treated as a whole checkout");
});

check("N1 a tracked file marked assume-unchanged or skip-worktree and then edited still counts as dirty", () => {
  for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
    const dir = repo();
    git(dir, "update-index", flag, "src/guard.ts");
    writeFileSync(join(dir, "src/guard.ts"), "export const guard = 77;\n");
    assert.equal(treeDirty(dir), true, `${flag}: an edited guard file hid behind the index bit`);
  }
  const clean = repo();
  assert.equal(treeDirty(clean), false, "control: no flag set means clean");
});

check("a GIT_DIR or GIT_WORK_TREE in the caller's environment cannot redirect the answer to another repository", () => {
  const clean = repo();
  const dirty = repo();
  writeFileSync(join(dirty, "src/guard.ts"), "export const guard = 99;\n");
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  try {
    process.env.GIT_DIR = join(dirty, ".git");
    process.env.GIT_WORK_TREE = dirty;
    assert.equal(treeDirty(clean), false, "a clean checkout was judged by the repository GIT_DIR pointed at");
    assert.equal(treeDirty(dirty), true, "control: the dirty checkout must still read dirty");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

check("the producer records the flag in the card it writes, taken before it creates any scratch of its own", () => {
  const source = readFileSync(join(ROOT, "scripts/ci/guard-scorecard.mjs"), "utf8");
  assert.match(source, /from '\.\/guard-scorecard-dirty\.mjs'/);
  assert.match(source, /const result = \{ schema: 1, version, sha, dirty,/);
  // the scratch dir inside the repo makes the tree look dirty, so the flag must be read first
  const flag = source.indexOf("treeDirty(REPO)");
  const scratch = source.indexOf("mkdtempSync(join(REPO, '.scorecard-'))");
  assert.ok(flag !== -1 && scratch !== -1, "presence claim failed: the flag or the scratch directory was not found");
  assert.ok(flag < scratch, "the dirty flag is read after the producer made its own scratch directory");
});

console.log(failed === 0 ? "\nAll guard scorecard dirty checks passed" : `\n${failed} guard scorecard dirty check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
