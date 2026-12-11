// Was the tree the guard scorecard ran in exactly the commit its sha names? The producer records the answer as
// `dirty` in the card, and the measured-record writer refuses a card that is not `dirty: false`: a card written on
// uncommitted guard edits that were later dropped would otherwise pass for a measurement at a clean commit.
//
// Unknown counts as dirty. A path that is not a directory, a directory that is not the root of a git checkout and
// any git failure all answer true, so a card can never claim a clean tree it could not check. Ignored files do not
// count (a worktree links an ignored node_modules in); untracked files that are not ignored do.
import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";

// git run without any GIT_* variable from the caller: GIT_DIR or GIT_WORK_TREE would point it at another repository.
function gitEnv() {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) if (!name.startsWith("GIT_")) env[name] = value;
  return env;
}

export function treeDirty(repo) {
  try {
    if (!statSync(repo).isDirectory()) return true;
    const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: repo, encoding: "utf8", env: gitEnv() });
    if (top.error || top.status !== 0) return true;
    // a subdirectory of a bigger checkout is not judged by its parent
    if (realpathSync(top.stdout.trim()) !== realpathSync(repo)) return true;
    const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: gitEnv() });
    if (status.error || status.status !== 0) return true;
    if (status.stdout.trim().length > 0) return true;
    // `git status` does not report a file with the assume-unchanged or skip-worktree bit, so an edited guard file could
    // hide behind one. Any tracked file carrying either bit counts as dirty: lowercase tags are assume-unchanged, S is
    // skip-worktree.
    const listed = spawnSync("git", ["ls-files", "-v"], { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: gitEnv() });
    if (listed.error || listed.status !== 0) return true;
    return listed.stdout.split("\n").some((line) => /^[a-zS] /.test(line));
  } catch {
    return true;
  }
}
