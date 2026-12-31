// Deepen a shallow clone before `next build`, so sitemap lastmod and the docs
// "last updated" dates come from real history.
//
// The deploy build clones with a limited depth. Its oldest fetched commit then
// looks like the last change of every file nobody touched since, which put
// 264 of 359 sitemap URLs on one date (2026-11-12T07:24:17Z, commit 56f73ec).
// The old build step ran `git fetch --unshallow 2>/dev/null || true`, which
// failed with no trace. This one tries origin, then the public repository
// URL, and prints what happened. It never fails the build: when the clone
// stays shallow, lib/git-last-modified.ts leaves boundary-dated pages without
// a lastmod instead of claiming a false date.
import { execFileSync, spawn } from "node:child_process";

const PUBLIC_URL = "https://github.com/yonatangross/orchestkit.git";
// Generous guess until successful fetches give us timings. Even two tries
// with cleanup take under 9 minutes of the job's 25 minutes.
const FETCH_TIMEOUT_MS = 240_000;

function fetchHistory(remote) {
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
  let cancel;
  return new Promise((resolve, reject) => {
    const posix = process.platform !== "win32";
    // Listen before Git starts: a signal in between would end this process
    // and leave Git and its helpers running. Handlers run on a later turn,
    // when everything below is set.
    cancel = signal => {
      exitCode ??= signals[signal];
      stop(signal);
    };
    for (const signal of Object.keys(signals)) process.on(signal, cancel);
    const child = spawn("git", ["fetch", "--unshallow", "--quiet", remote], {
      detached: posix,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", chunk => {
      if (stderr.length < 4096) stderr += chunk;
    });
    let stopping = false;
    let exitCode;
    function stop(signal = "SIGTERM") {
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      // Give Git's signal handler time to roll back shallow.lock. Never
      // unlink a lock ourselves: it may belong to a concurrent fetch.
      if (posix) processGroupSignal(child, signal);
      else {
        try {
          execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { timeout: 2000, stdio: "ignore" });
        } catch { child.kill(); }
      }
      // A helper can outlive git and keep stderr open. Bound the wait even
      // if the leader exits before the rest of the group.
      setTimeout(() => {
        if (posix) processGroupSignal(child, "SIGKILL");
        child.stderr.destroy();
        child.unref();
        if (exitCode) process.exit(exitCode);
        reject(new Error(`timed out after ${FETCH_TIMEOUT_MS / 1000}s`));
      }, 1000);
    }
    const timer = setTimeout(stop, FETCH_TIMEOUT_MS);
    child.once("error", err => {
      clearTimeout(timer);
      if (!stopping) reject(err);
    });
    child.once("close", code => {
      clearTimeout(timer);
      if (stopping) return;
      if (code === 0) resolve();
      else reject(new Error(stderr || `git exited with code ${code}`));
    });
  }).finally(() => {
    if (cancel) for (const signal of Object.keys(signals)) process.off(signal, cancel);
  });
}

function processGroupSignal(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch (err) {
    if (err.code !== "ESRCH") child.kill(signal);
  }
}

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

// git errors can echo a remote URL; drop any credentials in it before logging.
function firstLine(err) {
  const text = String(err?.stderr || err?.message || err);
  return text.split("\n")[0].replace(/\/\/[^/@\s]+@/g, "//***@");
}

let shallow;
try {
  shallow = git(["rev-parse", "--is-shallow-repository"]) === "true";
} catch {
  console.log("[git-unshallow] not a git work tree; sitemap lastmod will be omitted");
  process.exit(0);
}
if (!shallow) {
  console.log("[git-unshallow] full history present");
  process.exit(0);
}

for (const remote of ["origin", PUBLIC_URL]) {
  try {
    const start = Date.now();
    await fetchHistory(remote);
    console.log(`[git-unshallow] full history fetched from ${remote} in ${((Date.now() - start) / 1000).toFixed(1)}s`);
    process.exit(0);
  } catch (err) {
    console.warn(`[git-unshallow] fetch from ${remote === "origin" ? "origin" : PUBLIC_URL} failed: ${firstLine(err)}`);
    try { if (git(["rev-parse", "--is-shallow-repository"]) === "false") process.exit(0); } catch { /* keep trying */ }
  }
}
console.warn(
  "[git-unshallow] clone is still shallow; pages last changed before the clone boundary get no sitemap lastmod",
);
