#!/usr/bin/env node
// `ork:analytics outcomes record` grades one finished skill run on the ARTIFACT it left (a commit, a verdict
// file, a PR record, a PRD file), never on the agent's account of the run, and writes one small record to a
// LOCAL file. This slice has no network code: sending is a later slice behind its own setting.
//
// Both directions are pinned for every grader: a good artifact passes, a bad one fails, and a missing or
// unreadable one is `unknown`, never `pass`. The record is a closed shape, so a planted prompt string, path,
// branch name or sha must never reach the file.
import assert from "node:assert/strict";
import { withLock } from "../../src/skills/analytics/scripts/outcomes.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "../../src/skills/analytics/scripts/outcomes.mjs");
const ROOT_DIR = resolve(here, "../..");
const BLOCK_NETWORK = join(here, "fixtures/outcome-recorder-block-network.mjs");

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

// A complete owner record as this release writes it: pid, token, start nonce, host tag, pid namespace. Only a
// complete record written on this host and in this pid namespace may be judged dead.
const HOST_TAG = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
const PID_NS = (() => {
  try {
    return process.platform === "linux" ? /^pid:\[(\d+)\]$/.exec(readlinkSync("/proc/self/ns/pid"))?.[1] ?? "-" : "-";
  } catch {
    return "-";
  }
})();
const lockRecord = (pid, { token = "00000000-0000-4000-8000-000000000000", nonce = "-", host = HOST_TAG, ns = PID_NS } = {}) => `${pid}:${token}:${nonce}:${host}:${ns}\n`;
const deadPidOf = () => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim();
function withWait(ms, fn) {
  const saved = process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
  process.env.ORK_OUTCOMES_LOCK_WAIT_MS = String(ms);
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
    else process.env.ORK_OUTCOMES_LOCK_WAIT_MS = saved;
  }
}

const root = mkdtempSync(join(tmpdir(), "ork-outcomes-"));
let counter = 0;
function scratch(label) {
  counter += 1;
  const dir = join(root, `${label}-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Run the CLI against its own analytics directory so a test never touches a real one.
function run(args, { analytics = scratch("analytics"), env = {}, nodeArgs = [], noStart = false } = {}) {
  // Every grade needs the start of the run as evidence; a test says so by default, and can leave it out.
  const withStart = args[0] === "record" && !noStart && !args.includes("--started-ms") ? [...args, "--started-ms", String(Date.now() - 120000)] : args;
  const result = spawnSync(process.execPath, [...nodeArgs, SCRIPT, ...withStart], {
    encoding: "utf8",
    env: { ...process.env, ORK_ANALYTICS_DIR: analytics, ...env },
  });
  let record = null;
  try {
    record = JSON.parse(result.stdout);
  } catch {
    record = null;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, record, analytics };
}

function git(dir, ...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir, encoding: "utf8",
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

const starts = new Map();
const sinceOf = (repo) => starts.get(repo) ?? "0".repeat(40);
function repoWithCommit(message, file = "a.txt", content = "hello\n") {
  const dir = scratch("repo");
  git(dir, "init", "-q", "-b", "planted-branch-name");
  writeFileSync(join(dir, "start.txt"), "start\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "chore: start");
  starts.set(dir, git(dir, "rev-parse", "HEAD"));
  writeFileSync(join(dir, file), content);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", message);
  return dir;
}

// Consent needs a person at a terminal. The recorder checks isTTY on stdin and stdout, so the grant is driven
// through a real pseudo terminal (python3 pty), typing the answer when the prompt appears.
const PTY_DRIVER = [
  "import os, pty, select, sys",
  "argv = sys.argv[1:]",
  "answer = os.environ.get('TTY_ANSWER', 'YES').encode() + b'\\n'",
  "seat = os.environ.get('TTY_SEAT', 'abc').encode() + b'\\n'",
  "seat_sent = False",
  "pid, fd = pty.fork()",
  "if pid == 0:",
  "    os.execv(argv[0], argv)",
  "buf = b''; sent = False",
  "while True:",
  "    ready, _, _ = select.select([fd], [], [], 10)",
  "    if not ready: break",
  "    try: chunk = os.read(fd, 4096)",
  "    except OSError: break",
  "    if not chunk: break",
  "    buf += chunk",
  "    if not sent and b'Type YES' in buf:",
  "        os.write(fd, answer); sent = True",
  "    if sent and not seat_sent and b'Seat label' in buf:",
  "        os.write(fd, seat); seat_sent = True",
  "_, status = os.waitpid(pid, 0)",
  "sys.stdout.write(buf.decode(errors='replace'))",
  "sys.exit(os.waitstatus_to_exitcode(status))",
].join("\n");
function runTty(args, { analytics = scratch("analytics"), answer = "YES", seat = "abc" } = {}) {
  const result = spawnSync("python3", ["-c", PTY_DRIVER, process.execPath, SCRIPT, ...args], {
    encoding: "utf8", env: { ...process.env, ORK_ANALYTICS_DIR: analytics, TTY_ANSWER: answer, TTY_SEAT: seat },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, analytics };
}
const grant = (analytics, seat = "abc") => runTty(["setting", "set", "seats"], { analytics, seat });

const DIFF = [
  "diff --git a/src/app.js b/src/app.js",
  "--- a/src/app.js",
  "+++ b/src/app.js",
  "@@ -10,3 +10,5 @@ function x() {",
  " context",
  "+added one",
  "+added two",
  " context",
].join("\n");

// A create-pr call the way a run would make it: a repo whose HEAD is the PR head, the start sha, and the PR record
// (the fields `gh pr view --json number,title,state,url,headRefOid,createdAt` prints).
function prCall(overrides = {}, { repo = repoWithCommit("feat: one"), raw, remote = "https://github.com/o/r.git", pushed = true, pullRef = true } = {}) {
  const dir = scratch("pr");
  const head = git(repo, "rev-parse", "HEAD");
  // Local evidence that the head reached the PR's repository: a remote whose url names it, and a remote-tracking
  // ref at the head. A fixture with neither is a local-only checkout and must not pass.
  if (remote && !spawnSync("git", ["remote"], { cwd: repo, encoding: "utf8" }).stdout.includes("origin")) git(repo, "remote", "add", "origin", remote);
  if (pushed && remote) git(repo, "update-ref", "refs/remotes/origin/feat-x", head);
  // Evidence that the PR exists (#5699): the ref `git fetch origin +refs/pull/<n>/head:refs/ork-pr/origin/<n>/head`
  // leaves. GitHub serves refs/pull/<n>/head only for a real PR.
  const number = Number.isInteger(overrides.number) ? overrides.number : 1;
  if (pullRef && remote) git(repo, "update-ref", `refs/ork-pr/origin/${number}/head`, head);
  const body = raw ?? JSON.stringify({
    title: "feat: x", state: "OPEN", number: 1, url: "https://github.com/o/r/pull/1", headRefOid: head, createdAt: new Date().toISOString(), ...overrides,
  });
  return ["record", "--skill", "create-pr", "--pr-json", write(dir, "pr.json", body), "--repo", repo, "--since", sinceOf(repo)];
}

function write(dir, name, text) {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

// ---- commit ----
check("commit: a Conventional Commit with a clean patch passes", () => {
  const repo = repoWithCommit("feat(core): add the thing");
  const { status, record } = run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)]);
  assert.equal(status, 0);
  assert.equal(record.outcome, "pass");
  assert.equal(record.basis, "artifact_check");
  assert.equal(record.grader, "code");
});

check("commit: a message that is not a Conventional Commit fails", () => {
  const repo = repoWithCommit("wip stuff");
  assert.equal(run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)]).record.outcome, "fail");
});

check("commit: a token shape in the patch fails the secret scan", () => {
  const planted = "ghp_" + "a".repeat(36);
  const repo = repoWithCommit("feat: add config", "cfg.txt", `key=${planted}\n`);
  assert.equal(run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)]).record.outcome, "fail");
});

check("commit: a directory that is not a repository is unknown, never pass", () => {
  const record = run(["record", "--skill", "commit", "--repo", scratch("not-a-repo")]).record;
  assert.equal(record.outcome, "unknown");
});

check("commit: a missing directory is unknown", () => {
  assert.equal(run(["record", "--skill", "commit", "--repo", join(root, "nope")]).record.outcome, "unknown");
});

// ---- review-pr ----
const GOOD_VERDICT = [
  "## Verdict: request-changes",
  "- issue (blocking): src/app.js:11 the guard is missing",
  "- suggestion: src/app.js:12 rename this",
  "- praise: nice tests",
].join("\n");

check("review-pr: a verdict whose findings all sit in the diff passes", () => {
  const dir = scratch("rp");
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", GOOD_VERDICT), "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "pass");
});

check("review-pr: a finding on a line outside the diff fails", () => {
  const dir = scratch("rp");
  const verdict = GOOD_VERDICT.replace("src/app.js:11", "src/app.js:400");
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", verdict), "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "fail");
});

check("review-pr: a finding that names no file and line fails", () => {
  const dir = scratch("rp");
  const verdict = "## Verdict: approve\n- issue: this looks wrong somewhere\n";
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", verdict), "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "fail");
});

check("review-pr: a verdict with no approve or request-changes word fails", () => {
  const dir = scratch("rp");
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", "- praise: fine\n"), "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "fail");
});

check("review-pr: a missing verdict file is unknown", () => {
  const dir = scratch("rp");
  const record = run(["record", "--skill", "review-pr", "--verdict", join(dir, "none.md"), "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "unknown");
});

check("review-pr: an unreadable verdict (a directory) is unknown", () => {
  const dir = scratch("rp");
  const record = run(["record", "--skill", "review-pr", "--verdict", dir, "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "unknown");
});

check("review-pr: no diff to check the findings against is unknown", () => {
  const dir = scratch("rp");
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", GOOD_VERDICT), "--diff", join(dir, "none.diff")]).record;
  assert.equal(record.outcome, "unknown");
});

// ---- create-pr ----
check("create-pr: a PR record with a conventional title passes", () => {
  const dir = scratch("pr");
  const record = run(prCall({ title: "feat(core): add the thing" })).record;
  assert.equal(record.outcome, "pass");
});

check("create-pr: a title over 72 characters fails", () => {
  const dir = scratch("pr");
  const title = "feat: " + "x".repeat(80);
  assert.equal(run(prCall({ title })).record.outcome, "fail");
});

check("create-pr: a title that is not conventional fails", () => {
  const dir = scratch("pr");
  assert.equal(run(prCall({ title: "Update stuff" })).record.outcome, "fail");
});

check("create-pr: a missing PR record is unknown", () => {
  assert.equal(run(["record", "--skill", "create-pr", "--pr-json", join(root, "none.json")]).record.outcome, "unknown");
});

check("create-pr: a record that is not JSON is unknown", () => {
  const dir = scratch("pr");
  assert.equal(run(["record", "--skill", "create-pr", "--pr-json", write(dir, "pr.json", "not json")]).record.outcome, "unknown");
});

// ---- write-prd ----
const HEADINGS = ["Summary", "Contacts", "Background", "Objective", "Market Segments", "Value Propositions", "Solution", "Release"];
const prd = (names) => names.map((name, index) => `## ${index + 1}. ${name}\nThis section holds real content for the grader.\n`).join("\n");

check("write-prd: a document with all 8 headings passes", () => {
  const dir = scratch("prd");
  assert.equal(run(["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", prd(HEADINGS))]).record.outcome, "pass");
});

check("write-prd: a document missing one heading fails", () => {
  const dir = scratch("prd");
  assert.equal(run(["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", prd(HEADINGS.slice(0, 7)))]).record.outcome, "fail");
});

check("write-prd: a missing document is unknown", () => {
  assert.equal(run(["record", "--skill", "write-prd", "--prd", join(root, "PRD-none.md")]).record.outcome, "unknown");
});

// ---- the record is a closed shape ----
const ALLOWED = new Set([
  "record_id", "day", "skill", "version", "channel", "outcome", "basis", "grader", "grader_version", "failure_class",
  "duration_bucket", "harness", "cc_version", "model_family", "seat", "consent_version",
]);

check("a record holds only the allowed fields, and never a prompt, path, branch name or sha", () => {
  const planted = "PLANTED-PROMPT-TEXT-7731";
  const repo = repoWithCommit(`feat: ${planted}`);
  const analytics = scratch("analytics");
  grant(analytics);
  const result = run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)], { analytics });
  const file = readFileSync(join(analytics, "skill-outcomes.jsonl"), "utf8");
  for (const key of Object.keys(JSON.parse(file.trim().split("\n")[0]))) {
    assert.ok(ALLOWED.has(key), `unexpected field ${key}`);
  }
  assert.equal(file.includes(planted), false, "prompt text reached the file");
  assert.equal(file.includes(repo), false, "a path reached the file");
  assert.equal(file.includes("planted-branch-name"), false, "a branch name reached the file");
  assert.equal(result.stdout.includes(repo), false, "a path reached stdout");
  const sha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();
  assert.equal(file.includes(sha.slice(0, 10)), false, "a sha reached the file");
});

check("a record is appended, one line per run", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)], { analytics });
  run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)], { analytics });
  assert.equal(readFileSync(join(analytics, "skill-outcomes.jsonl"), "utf8").trim().split("\n").length, 2);
});

check("a skill outside the four graded ones is refused and writes nothing", () => {
  const analytics = scratch("analytics");
  const result = run(["record", "--skill", "brainstorm"], { analytics });
  assert.equal(result.status, 2);
  assert.equal(existsSync(join(analytics, "skill-outcomes.jsonl")), false);
});

check("the duration is bucketed, never the raw time", () => {
  const repo = repoWithCommit("feat: one");
  const record = run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo), "--started-ms", String(Date.now() - 30000), "--ended-ms", String(Date.now())]).record;
  assert.equal(record.duration_bucket, "<1m");
  assert.equal("duration_ms" in record, false);
});

check("a cc version that is not a plain version is dropped, not stored", () => {
  const repo = repoWithCommit("feat: one");
  const record = run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo), "--cc-version", "2.1.340 /Users/me/secret"]).record;
  assert.equal(record.cc_version, null);
});

// ---- the setting, consent and withdrawal ----
check("the share setting is off by default", () => {
  const result = run(["setting", "get"]);
  assert.equal(result.record.share, "off");
});

check("turning sharing on from a non-interactive shell changes nothing, with or without the yes flag", () => {
  const analytics = scratch("analytics");
  const result = run(["setting", "set", "seats"], { analytics });
  assert.equal(result.status, 2);
  assert.equal(run(["setting", "set", "seats", "--yes"], { analytics }).status, 2, "the yes flag must not replace a terminal");
  assert.match(result.stderr, /interactive terminal/);
  assert.match(result.stderr, /Record skill results on this machine/);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off");
  assert.equal(existsSync(join(analytics, "outcomes-consent.jsonl")), false);
});

check("turning sharing on at a terminal, typing YES, writes the setting and one consent receipt", () => {
  const analytics = scratch("analytics");
  const result = grant(analytics);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "seats");
  const receipts = readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].event, "granted");
  assert.equal(receipts[0].purpose, "skill-outcomes");
  assert.equal(receipts[0].method, "tty_typed");
  assert.match(receipts[0].consent_version, /^[0-9a-f]{16}$/);
});

check("turning sharing off writes a withdrawal row and the setting reads off", () => {
  const analytics = scratch("analytics");
  grant(analytics);
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off");
  const events = readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).event);
  assert.deepEqual(events, ["granted", "withdrawn"]);
});

check("the public value is refused (not designed yet)", () => {
  const result = run(["setting", "set", "public", "--yes"]);
  assert.equal(result.status, 2);
  assert.equal(run(["setting", "get"], { analytics: result.analytics }).record.share, "off");
});

check("the seat label comes from the person at the terminal, never from an argument", () => {
  const repo = repoWithCommit("feat: one");
  const args = ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)];
  const off = run([...args, "--seat", "zzz"]).record;
  assert.equal("seat" in off, false, "no seat in off mode");
  const analytics = scratch("analytics");
  grant(analytics, "abc");
  const on = run([...args, "--seat", "zzz"], { analytics }).record;
  assert.equal(on.seat, "abc", "the argument must not override the typed label");
  assert.match(on.consent_version, /^[0-9a-f]{16}$/);
});

check("a seat label that is not 2 to 6 lowercase letters or digits is refused and nothing changes", () => {
  for (const bad of ["a", "Abc", "abc/def", "has space", "toolongname", "123456789"]) {
    const analytics = scratch("analytics");
    const result = grant(analytics, bad);
    assert.equal(result.status, 2, `seat ${bad} was accepted`);
    assert.equal(run(["setting", "get"], { analytics }).record.share, "off");
    assert.equal(existsSync(join(analytics, "outcomes-consent.jsonl")), false);
  }
});

// ---- no network code, and none reached at run time ----
check("the recorder source imports no network module", () => {
  const source = readFileSync(SCRIPT, "utf8");
  for (const banned of ["node:http", "node:https", "node:net", "node:tls", "node:dns", "node:dgram", "fetch(", "XMLHttpRequest", "WebSocket", "undici"]) {
    assert.equal(source.includes(banned), false, `the recorder mentions ${banned}`);
  }
});

check("every command runs with in-process network calls blocked and none is attempted (child processes: see the PATH shim check)", () => {
  const repo = repoWithCommit("feat: one");
  const dir = scratch("net");
  const analytics = scratch("analytics");
  const argsList = [
    ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)],
    ["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", GOOD_VERDICT), "--diff", write(dir, "d.diff", DIFF)],
    prCall(),
    ["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", prd(HEADINGS))],
    ["setting", "get"],
    ["setting", "set", "off"],
    ["show"],
  ];
  const marker = join(dir, "network-attempts.txt");
  for (const args of argsList) {
    const result = run(args, { analytics, env: { ORK_TEST_NETWORK_MARKER: marker }, nodeArgs: ["--import", BLOCK_NETWORK] });
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  }
  assert.equal(existsSync(marker), false, `a network call was attempted: ${existsSync(marker) ? readFileSync(marker, "utf8") : ""}`);
});

check("the network block really blocks (control: a fetch from the preload context is recorded)", () => {
  const dir = scratch("net-control");
  const marker = join(dir, "network-attempts.txt");
  const probe = write(dir, "probe.mjs", "try { await fetch('http://127.0.0.1:9/'); } catch {}\n");
  spawnSync(process.execPath, ["--import", BLOCK_NETWORK, probe], { env: { ...process.env, ORK_TEST_NETWORK_MARKER: marker } });
  assert.equal(existsSync(marker), true, "the blocker did not record a planted fetch, so the check above proves nothing");
});


// ---- review round 1 (Opus privacy HOLD on c011d7d2) ----
// MUST 3: the git child must not reach a network or run repo-configured programs.
const gitVersion = (() => {
  const match = /(\d+)\.(\d+)/.exec(spawnSync("git", ["--version"], { encoding: "utf8" }).stdout);
  return match ? Number(match[1]) * 1000 + Number(match[2]) : 0;
})();

function shellScript(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function partialClone(marker) {
  const dir = scratch("partial");
  const origin = join(dir, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "uploadpack.allowFilter", "true");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(join(origin, "a.txt"), "one\n");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "chore: start");
  const since = git(origin, "rev-parse", "HEAD");
  writeFileSync(join(origin, "a.txt"), "one\ntwo\n");
  git(origin, "commit", "-q", "-am", "feat: second");
  const clone = join(dir, "clone");
  const cloned = spawnSync("git", ["clone", "-q", "--filter=blob:none", "--no-checkout", `file://${origin}`, clone], { encoding: "utf8" });
  assert.equal(cloned.status, 0, cloned.stderr);
  const hook = shellScript(dir, "upload-pack-marker.sh", `echo fetch >> "${marker}"\nexec git upload-pack "$@"`);
  git(clone, "config", "remote.origin.uploadpack", hook);
  return { clone, since };
}

check("a partial clone is graded without a lazy fetch (control: plain git show does fetch)", () => {
  if (gitVersion < 2045) { console.log("  (git older than 2.45 has no GIT_NO_LAZY_FETCH; the recorder must treat such a clone as unknown)"); }
  const dir = scratch("lazy");
  const controlMarker = join(dir, "control-marker");
  const control = partialClone(controlMarker);
  spawnSync("git", ["show", "HEAD", "--format=", "--patch"], { cwd: control.clone, encoding: "utf8" });
  assert.equal(existsSync(controlMarker), true, "the detector never saw a lazy fetch, so the check below proves nothing");

  const marker = join(dir, "marker");
  const target = partialClone(marker);
  const record = run(["record", "--skill", "commit", "--repo", target.clone, "--since", target.since]).record;
  assert.equal(existsSync(marker), false, "the recorder triggered a lazy fetch");
  assert.equal(record.outcome, "unknown", "an unreadable patch must be unknown, never pass");
});

check("a repo-configured textconv program is not run (control: plain git show runs it)", () => {
  const make = (marker) => {
    const dir = scratch("textconv");
    git(dir, "init", "-q", "-b", "main");
    const driver = shellScript(dir, "driver.sh", `echo ran >> "${marker}"\ncat "$1"`);
    git(dir, "config", "diff.evil.textconv", driver);
    writeFileSync(join(dir, ".gitattributes"), "*.txt diff=evil\n");
    writeFileSync(join(dir, "start.txt"), "start\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "chore: start");
    const since = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "a.txt"), "hello\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "feat: add a");
    return { dir, since };
  };
  const controlMarker = join(scratch("tm"), "control");
  const control = make(controlMarker);
  spawnSync("git", ["show", "HEAD", "--format=", "--patch"], { cwd: control.dir, encoding: "utf8" });
  assert.equal(existsSync(controlMarker), true, "the control never ran the driver, so the check below proves nothing");

  const marker = join(scratch("tm"), "run");
  const target = make(marker);
  const record = run(["record", "--skill", "commit", "--repo", target.dir, "--since", target.since]).record;
  assert.equal(existsSync(marker), false, "the recorder ran a textconv program from repo config");
  assert.equal(record.outcome, "pass");
});

check("no network tool on PATH is ever started by any command (curl, wget, nc, ssh shims; control: a shim fires)", () => {
  const dir = scratch("shim");
  const marker = join(dir, "marker");
  for (const tool of ["curl", "wget", "nc", "ssh", "scp"]) shellScript(dir, tool, `echo ${tool} >> "${marker}"`);
  const env = { PATH: `${dir}:${process.env.PATH}` };
  spawnSync("curl", ["http://127.0.0.1:9/"], { env: { ...process.env, ...env } });
  assert.equal(existsSync(marker), true, "the shim does not fire, so the check below proves nothing");
  rmSync(marker);

  const repo = repoWithCommit("feat: one");
  const work = scratch("shim-work");
  const analytics = scratch("analytics");
  const argsList = [
    ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)],
    ["record", "--skill", "review-pr", "--verdict", write(work, "v.md", GOOD_VERDICT), "--diff", write(work, "d.diff", DIFF)],
    prCall(),
    ["record", "--skill", "write-prd", "--prd", write(work, "PRD-x.md", prd(HEADINGS))],
    ["setting", "get"], ["setting", "set", "off"], ["show"],
  ];
  for (const args of argsList) run(args, { analytics, env });
  assert.equal(existsSync(marker), false, `a network tool was started: ${existsSync(marker) ? readFileSync(marker, "utf8") : ""}`);
});

check("the recorder starts only git: one child_process import, every call names git", () => {
  const source = readFileSync(SCRIPT, "utf8");
  const imports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"node:child_process"/g)].flatMap((m) => m[1].split(",").map((n) => n.trim()).filter(Boolean));
  assert.deepEqual(imports, ["execFileSync"], "only execFileSync may be imported from node:child_process");
  const calls = [...source.matchAll(/execFileSync\(\s*([^,)]+)/g)].map((m) => m[1].trim());
  assert.ok(calls.length >= 1);
  for (const first of calls) assert.equal(first, '"git"', `execFileSync starts ${first}`);
  assert.equal(/\bchild_process\b/.test(source.replace(/import[^;]*node:child_process";/g, "")), false, "child_process used another way");
});

// MUST 2: what withdrawal does to old rows.
const rowsOf = (analytics) => {
  const file = join(analytics, "skill-outcomes.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
};

check("withdrawal deletes every row recorded under consent and keeps the receipts", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  const args = ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)];
  run(args, { analytics });
  assert.equal(rowsOf(analytics).length, 0, "off mode wrote a row");
  grant(analytics);
  run(args, { analytics });
  run(args, { analytics });
  assert.equal(rowsOf(analytics).filter((r) => r.consent_version !== null).length, 2);
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  assert.equal(rowsOf(analytics).length, 0, "a row recorded under consent survived the withdrawal");
  const events = readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).event);
  assert.deepEqual(events, ["granted", "withdrawn"], "the audit trail is kept");
  run(args, { analytics });
  assert.equal(rowsOf(analytics).length, 0, "recording continued after the withdrawal");
});

check("a later grant gets a new install id (two consent periods are not linked)", () => {
  const analytics = scratch("analytics");
  grant(analytics);
  const first = JSON.parse(readFileSync(join(analytics, "outcomes-setting.json"), "utf8")).install_id;
  run(["setting", "set", "off"], { analytics });
  grant(analytics);
  const second = JSON.parse(readFileSync(join(analytics, "outcomes-setting.json"), "utf8")).install_id;
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.notEqual(first, second);
});

// SHOULD 2: consent needs a person.
check("a wrong typed answer changes nothing and writes no receipt", () => {
  const analytics = scratch("analytics");
  const result = runTty(["setting", "set", "seats"], { analytics, answer: "yes please" });
  assert.equal(result.status, 2);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off");
  assert.equal(existsSync(join(analytics, "outcomes-consent.jsonl")), false);
});

// SHOULD 1: the grader bypasses found in review.
const reviewOutcome = (verdict, diff = DIFF) => {
  const dir = scratch("rp");
  return run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", verdict), "--diff", write(dir, "d.diff", diff)]).record.outcome;
};

check("review-pr: each bypass the review found now fails", () => {
  const bypasses = {
    "no verdict yet, could not approve": "No verdict yet, I could not approve or reject without reading.\n- praise: ok\n",
    "bold finding at a line outside the diff": "## Verdict: approve\n- **Issue**: src/nowhere.js:999 made up\n",
    "numbered finding with no location": "## Verdict: approve\n1. issue: no location at all\n",
    "heading finding with no location": "## Verdict: approve\n### Issue: also none\n",
    "bullet under Blockers with no location": "## Verdict: approve\n## Blockers\n- the guard is missing in the handler\n",
  };
  for (const [name, text] of Object.entries(bypasses)) assert.equal(reviewOutcome(text), "fail", name);
});

check("review-pr: real shapes still pass (bold verdict line, bold finding in the diff, Blockers bullets with locations)", () => {
  assert.equal(reviewOutcome("**Verdict:** request-changes\n- **issue**: src/app.js:11 the guard is missing\n"), "pass");
  assert.equal(reviewOutcome("## Verdict: approve\n## Blockers\n- src/app.js:12 rename this\n- praise: tests are clear\n"), "pass");
});

check("create-pr: the basis says the caller supplied the record (the recorder did not fetch it)", () => {
  const dir = scratch("pr");
  const record = run(prCall()).record;
  assert.equal(record.outcome, "pass");
  assert.equal(record.basis, "caller_supplied");
});

check("commit: needs a start sha, and HEAD must be a new commit that descends from it", () => {
  const repo = repoWithCommit("feat: one");
  const outcome = (...extra) => run(["record", "--skill", "commit", "--repo", repo, ...extra]).record.outcome;
  assert.equal(outcome(), "unknown", "no start sha: HEAD cannot be tied to the run");
  assert.equal(outcome("--since", "0".repeat(40)), "unknown", "a start sha this repo does not have");
  assert.equal(outcome("--since", git(repo, "rev-parse", "HEAD")), "fail", "HEAD is the start sha: no new commit");
  git(repo, "checkout", "-q", "-b", "elsewhere", sinceOf(repo));
  writeFileSync(join(repo, "other.txt"), "x\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "feat: on another branch");
  const sibling = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "planted-branch-name");
  assert.equal(outcome("--since", sibling), "fail", "HEAD does not descend from the start sha");
  assert.equal(outcome("--since", sinceOf(repo)), "pass");
});

check("write-prd: eight bare headings with no body fail", () => {
  const dir = scratch("prd");
  const bare = HEADINGS.map((name, index) => `## ${index + 1}. ${name}\n`).join("\n");
  assert.equal(run(["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", bare)]).record.outcome, "fail");
});

// NIT 3: a no-op withdrawal.
check("turning an already-off setting off is a no-op with no receipt row", () => {
  const analytics = scratch("analytics");
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  assert.equal(existsSync(join(analytics, "outcomes-consent.jsonl")), false);
});


// ---- operator decision on MUST 1, and Codex review of c011d7d2 ----
const emptyHome = () => scratch("home");
const inHome = (home) => ({ ORK_ANALYTICS_DIR: "", HOME: home });

check("off or unset: every grader prints its result and writes nothing under HOME", () => {
  const home = emptyHome();
  const repo = repoWithCommit("feat: one");
  const work = scratch("off-work");
  const cases = [
    ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)],
    ["record", "--skill", "review-pr", "--verdict", write(work, "v.md", GOOD_VERDICT), "--diff", write(work, "d.diff", DIFF)],
    prCall(),
    ["record", "--skill", "write-prd", "--prd", write(work, "PRD-x.md", prd(HEADINGS))],
    ["record", "--skill", "write-prd", "--prd", join(work, "absent.md")],
  ];
  for (const args of cases) {
    const result = run(args, { env: inHome(home) });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(["pass", "fail", "unknown"].includes(result.record.outcome), "the grade must still be printed");
    assert.equal(result.record.consent_version, null);
  }
  assert.deepEqual(readdirSync(home), [], "something was created under HOME in off mode");
});

check("after a withdrawal the same inputs write nothing again, and the file did not grow", () => {
  const home = emptyHome();
  const repo = repoWithCommit("feat: one");
  const args = ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)];
  const env = inHome(home);
  const analytics = join(home, ".claude", "analytics");
  runTty(["setting", "set", "seats"], { analytics });
  run(args, { analytics });
  assert.equal(rowsOf(analytics).length, 1);
  run(["setting", "set", "off"], { analytics });
  const before = existsSync(join(analytics, "skill-outcomes.jsonl")) ? readFileSync(join(analytics, "skill-outcomes.jsonl"), "utf8") : "";
  run(args, { analytics });
  const after = existsSync(join(analytics, "skill-outcomes.jsonl")) ? readFileSync(join(analytics, "skill-outcomes.jsonl"), "utf8") : "";
  assert.equal(after, before);
  assert.equal(before, "");
  void env;
});

check("an unreadable setting file counts as off: nothing is written", () => {
  const analytics = scratch("analytics");
  writeFileSync(join(analytics, "outcomes-setting.json"), "{ not json");
  const repo = repoWithCommit("feat: one");
  run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)], { analytics });
  assert.equal(existsSync(join(analytics, "skill-outcomes.jsonl")), false);
});

// MUST 4: nothing untrusted is copied into a row.
check("the plugin version comes from the manifest and only if it is a plain release or prerelease version", () => {
  const versionFor = (version) => {
    const root = scratch("plugin");
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
    const repo = repoWithCommit("feat: one");
    return run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)], { env: { CLAUDE_PLUGIN_ROOT: root } }).record;
  };
  assert.equal(versionFor("11.0.1").version, "11.0.1");
  assert.equal(versionFor("11.0.1").channel, "stable");
  assert.equal(versionFor("11.1.0-alpha.3").channel, "alpha");
  for (const hostile of ["1.2.3-" + "ghp_" + "a".repeat(36), "1.2.3-/Users/me/x", "1.2.3+build.secret", "1.2.3-alpha.1.extra"]) {
    const record = versionFor(hostile);
    assert.equal(record.version, null, `version ${hostile} was copied`);
    assert.equal(record.channel, null);
  }
});

check("a Claude Code version must look like one: odd shapes are dropped", () => {
  const repo = repoWithCommit("feat: one");
  const cc = (value) => run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo), "--cc-version", value]).record.cc_version;
  assert.equal(cc("2.1.340"), "2.1.340");
  for (const odd of ["20261209.123456.1", "123.456.7890", "2.1", "2.1.340-secret"]) assert.equal(cc(odd), null, odd);
});

// MUST 5: the receipt is durable before consent takes effect.
check("a failed receipt write leaves sharing off, exits non-zero, and a retry recovers the receipt", () => {
  const analytics = scratch("analytics");
  mkdirSync(join(analytics, "outcomes-consent.jsonl"));
  const failed = grant(analytics);
  assert.notEqual(failed.status, 0);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off", "sharing was left on without a receipt");
  rmSync(join(analytics, "outcomes-consent.jsonl"), { recursive: true });
  assert.equal(grant(analytics).status, 0);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "seats");
  const receipts = readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 1);
});

check("a failed receipt write on withdrawal still stops recording and deletes the rows; a retry writes the receipt", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  const args = ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)];
  grant(analytics);
  run(args, { analytics });
  const receiptFile = join(analytics, "outcomes-consent.jsonl");
  const saved = readFileSync(receiptFile, "utf8");
  rmSync(receiptFile);
  mkdirSync(receiptFile);
  const failed = run(["setting", "set", "off"], { analytics });
  assert.notEqual(failed.status, 0);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off", "recording must stop even if the receipt fails");
  assert.equal(rowsOf(analytics).length, 0, "consented rows must be deleted even if the receipt fails");
  rmSync(receiptFile, { recursive: true });
  writeFileSync(receiptFile, saved);
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  const events = readFileSync(receiptFile, "utf8").trim().split("\n").map((line) => JSON.parse(line).event);
  assert.deepEqual(events, ["granted", "withdrawn"]);
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  assert.equal(readFileSync(receiptFile, "utf8").trim().split("\n").length, 2, "a second off must not add a receipt");
});

// SHOULD: owner-only files.
check("files and the directory this recorder creates are owner-only (0700 and 0600)", () => {
  const home = emptyHome();
  const analytics = join(home, ".claude", "analytics");
  const repo = repoWithCommit("feat: one");
  runTty(["setting", "set", "seats"], { analytics });
  run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)], { analytics });
  const mode = (path) => statSync(path).mode & 0o777;
  assert.equal(mode(analytics), 0o700);
  for (const name of ["outcomes-setting.json", "outcomes-consent.jsonl", "skill-outcomes.jsonl"]) assert.equal(mode(join(analytics, name)), 0o600, name);
});

check("the consent text describes the local record, the seat label, how it is kept and what withdrawal does", () => {
  const { stderr } = run(["setting", "set", "seats"]);
  for (const needle of [/skill-outcomes\.jsonl/, /seat label/i, /model family/i, /stops recording/i, /deletes the records/i, /receipts stay/i, /nothing is sent/i]) {
    assert.match(stderr, needle);
  }
});

// Codex MUST 3: the artifact must be evidence, not a claim.
check("review-pr: a diff that is not a diff is unknown, never a pass or a fail", () => {
  const dir = scratch("rp");
  const verdict = "**Verdict:** approve\n- **issue**: absent.txt:900 made up\n";
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", verdict), "--diff", write(dir, "d.diff", "no diff available\n")]).record;
  assert.equal(record.outcome, "unknown");
});

check("write-prd: eight headings inside a fenced code block are not a PRD", () => {
  const dir = scratch("prd");
  const fenced = "Here is an example.\n\n```markdown\n" + prd(HEADINGS) + "```\n";
  assert.equal(run(["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", fenced)]).record.outcome, "fail");
});

check("create-pr: a record with no PR number, no known state or a url for another PR is unknown", () => {
  const outcome = (overrides) => run(prCall(overrides)).record.outcome;
  assert.equal(outcome({ number: 12, url: "https://github.com/o/r/pull/12" }), "pass");
  assert.equal(outcome({ state: "WHATEVER" }), "unknown");
  assert.equal(outcome({ number: "12", url: "https://github.com/o/r/pull/12" }), "unknown");
  assert.equal(outcome({ url: "https://github.com/o/r/pull/99" }), "unknown", "the url names another PR");
  assert.equal(outcome({ url: "http://example.com/pull/1" }), "unknown", "not a github pull url");
  assert.equal(run(prCall({}, { raw: JSON.stringify({ title: "feat: x" }) })).record.outcome, "unknown");
});


// ---- Codex round 2 on 636b5244 ----
const rowsIn = (analytics) => rowsOf(analytics);
const receiptsOf = (analytics) => readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const commitArgs = (repo) => ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)];

// M1: the git child gets a scrubbed environment, in off mode too.
check("git runs with a scrubbed environment: trace and config variables from the caller do nothing (control: plain git obeys them)", () => {
  const dir = scratch("trace");
  const files = { GIT_TRACE: join(dir, "trace.txt"), GIT_TRACE2_EVENT: join(dir, "t2event.txt"), GIT_TRACE2: join(dir, "t2.txt"), GIT_TRACE_SETUP: join(dir, "setup.txt"), GIT_TRACE_PERFORMANCE: join(dir, "perf.txt") };
  const env = { ...files, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "trace2.eventTarget", GIT_CONFIG_VALUE_0: join(dir, "cfg-trace.txt") };
  const control = repoWithCommit("feat: one");
  spawnSync("git", ["log", "-1"], { cwd: control, env: { ...process.env, ...env } });
  assert.equal(existsSync(files.GIT_TRACE), true, "the control never wrote a trace, so the check below proves nothing");
  for (const path of [...Object.values(files), join(dir, "cfg-trace.txt")]) rmSync(path, { force: true });

  const repo = repoWithCommit("feat: one");
  const off = run(commitArgs(repo), { env });
  assert.equal(off.record.outcome, "pass");
  const analytics = scratch("analytics");
  grant(analytics);
  run(commitArgs(repo), { analytics, env });
  for (const path of [...Object.values(files), join(dir, "cfg-trace.txt")]) assert.equal(existsSync(path), false, `git wrote ${path}`);
});

check("git does not verify signatures or start a signing program (control: plain git log does)", () => {
  const keygen = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(scratch("key"), "k")], { encoding: "utf8" });
  if (keygen.error) { console.log("  (ssh-keygen not available, skipped)"); return; }
  const home = scratch("sighome");
  const key = join(home, "key");
  assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]).status, 0);
  const marker = join(home, "ssh-marker");
  const shim = shellScript(home, "ssh-keygen-shim.sh", `echo called >> "${marker}"\nexec ssh-keygen "$@"`);
  writeFileSync(join(home, "allowed"), "");
  const config = join(home, ".gitconfig");
  writeFileSync(config, `[log]\n\tshowSignature = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = ${shim}\n\tallowedSignersFile = ${join(home, "allowed")}\n[user]\n\tsigningkey = ${key}.pub\n`);
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: config };
  const repo = scratch("signed");
  const sh = (args) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  sh(["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "s.txt"), "s\n");
  sh(["add", "."]);
  sh(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "chore: start"]);
  const since = sh(["rev-parse", "HEAD"]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  sh(["add", "."]);
  sh(["commit", "-q", "-S", "-m", "feat: signed"]);
  rmSync(marker, { force: true });
  spawnSync("git", ["log", "-1"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(existsSync(marker), true, "the control never started the signing program, so the check below proves nothing");
  rmSync(marker);
  const record = run(["record", "--skill", "commit", "--repo", repo, "--since", since], { env: { HOME: home, GIT_CONFIG_GLOBAL: config } }).record;
  assert.equal(existsSync(marker), false, "the recorder made git start a signature verifier");
  assert.equal(record.outcome, "pass");
});

// M2: a row is appended only under an active grant for this install and this consent text.
check("a row is stored only with a receipt that matches the install id and the current consent text", () => {
  const repo = repoWithCommit("feat: one");
  // a setting with no receipt at all
  const bare = scratch("analytics");
  writeFileSync(join(bare, "outcomes-setting.json"), JSON.stringify({ share: "seats", install_id: "x".repeat(36), seat: "abc" }));
  const noReceipt = run(commitArgs(repo), { analytics: bare }).record;
  assert.equal(rowsIn(bare).length, 0, "a row was stored with no receipt");
  assert.equal(noReceipt.consent_version, null, "the record claimed a consent that does not exist");
  assert.equal(run(["setting", "get"], { analytics: bare }).record.recording, false);

  const edit = (mutate) => {
    const analytics = scratch("analytics");
    grant(analytics);
    const file = join(analytics, "outcomes-consent.jsonl");
    const lines = receiptsOf(analytics).map((r) => JSON.stringify(mutate(r)));
    writeFileSync(file, `${lines.join("\n")}\n`);
    return analytics;
  };
  const older = edit((r) => ({ ...r, consent_version: "0123456789abcdef" }));
  assert.equal(run(commitArgs(repo), { analytics: older }).record.consent_version, null);
  assert.equal(rowsIn(older).length, 0, "a row was stored under an older consent text");
  const foreign = edit((r) => ({ ...r, install_id: "y".repeat(36) }));
  run(commitArgs(repo), { analytics: foreign });
  assert.equal(rowsIn(foreign).length, 0, "a row was stored under another install id");
  const withdrawn = edit((r) => ({ ...r, event: "withdrawn" }));
  run(commitArgs(repo), { analytics: withdrawn });
  assert.equal(rowsIn(withdrawn).length, 0, "a row was stored after a withdrawal receipt");

  const good = scratch("analytics");
  grant(good);
  const stored = run(commitArgs(repo), { analytics: good }).record;
  assert.equal(rowsIn(good).length, 1);
  assert.equal(stored.consent_version, receiptsOf(good)[0].consent_version);
  assert.equal(run(["setting", "get"], { analytics: good }).record.recording, true);
});

// M3: the consent check, the append and the withdrawal share one lock.
const raceFixture = join(here, "fixtures/outcome-recorder-lock-race.mjs");
const race = (analytics, args) => JSON.parse(spawnSync(process.execPath, [raceFixture, analytics, SCRIPT, ...args], { encoding: "utf8" }).stdout);

check("a record waits for the lock and then stores its row", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  run(commitArgs(repo), { analytics });
  const result = race(analytics, [...commitArgs(repo), "--started-ms", String(Date.now() - 120000)]);
  assert.equal(result.exitedWhileHeld, false, "the record did not wait for the lock");
  assert.equal(result.rowsWhileHeld, 1, "a row was stored while the lock was held");
  assert.equal(result.code, 0);
  assert.equal(result.rowsAfter, 2);
  assert.equal(result.lockLeft, false);
});

check("a withdrawal waits for the lock and then completes: setting off, rows gone", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  run(commitArgs(repo), { analytics });
  const result = race(analytics, ["setting", "set", "off"]);
  assert.equal(result.exitedWhileHeld, false, "the withdrawal did not wait for the lock");
  assert.equal(result.settingWhileHeld, "seats");
  assert.equal(result.rowsWhileHeld, 1);
  assert.equal(result.code, 0);
  assert.equal(result.settingAfter, "off");
  assert.equal(result.rowsAfter, 0);
});

check("a lock that stays held makes the command fail without storing anything; an old EMPTY lock is never broken either", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  const lock = join(analytics, "outcomes.lock");
  writeFileSync(lock, "held\n");
  const blocked = run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "300" } });
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /lock/);
  assert.equal(rowsIn(analytics).length, 0);
  const old = new Date(Date.now() - 120000);
  utimesSync(lock, old, old);
  assert.notEqual(run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "300" } }).status, 0, "a lock with content but no readable owner was broken by age");
  assert.equal(readFileSync(lock, "utf8"), "held\n");
  // An empty lock has no owner to judge (#5699 finding 2: an age rule let a waiter remove a lock whose creator was
  // paused before writing its record, and both entered). It fails closed, however old, and names the file.
  writeFileSync(lock, "");
  utimesSync(lock, old, old);
  const empty = run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "300" } });
  assert.notEqual(empty.status, 0, "an old empty lock was broken by age");
  assert.match(empty.stderr, /remove .*outcomes\.lock/);
  assert.equal(readFileSync(lock, "utf8"), "");
  assert.equal(rowsIn(analytics).length, 0);
  // Control: removed by hand, the same command stores its row and leaves no lock or temp file behind.
  rmSync(lock);
  assert.equal(run(commitArgs(repo), { analytics }).status, 0);
  assert.equal(rowsIn(analytics).length, 1);
  assert.deepEqual(readdirSync(analytics).filter((name) => name.startsWith("outcomes.lock")), []);
});

// M4: no pass without evidence from the run.
check("every grader needs the start of the run: without it the outcome is unknown", () => {
  const repo = repoWithCommit("feat: one");
  const work = scratch("nostart");
  const cases = [
    commitArgs(repo),
    ["record", "--skill", "review-pr", "--verdict", write(work, "v.md", GOOD_VERDICT), "--diff", write(work, "d.diff", DIFF)],
    prCall({}, { repo }),
    ["record", "--skill", "write-prd", "--prd", write(work, "PRD-x.md", prd(HEADINGS))],
  ];
  for (const args of cases) assert.equal(run(args, { noStart: true }).record.outcome, "unknown", args.slice(0, 3).join(" "));
  for (const args of cases) assert.equal(run(args).record.outcome, "pass", `with the start: ${args.slice(0, 3).join(" ")}`);
});

check("an artifact older than the run is unknown: a verdict file, a PRD file or a PR record that existed before", () => {
  const old = new Date(Date.now() - 3600000);
  const work = scratch("old");
  const verdict = write(work, "v.md", GOOD_VERDICT);
  const diff = write(work, "d.diff", DIFF);
  const doc = write(work, "PRD-x.md", prd(HEADINGS));
  for (const path of [verdict, diff, doc]) utimesSync(path, old, old);
  assert.equal(run(["record", "--skill", "review-pr", "--verdict", verdict, "--diff", diff]).record.outcome, "unknown");
  assert.equal(run(["record", "--skill", "write-prd", "--prd", doc]).record.outcome, "unknown");
  const args = prCall();
  utimesSync(args[4], old, old);
  assert.equal(run(args).record.outcome, "unknown");
});

check("commit: a HEAD that is older than the run is unknown (an unrelated existing checkout)", () => {
  const dir = scratch("oldrepo");
  const env = { ...process.env, GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" };
  const sh = (...args) => { const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  sh("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "1\n");
  sh("add", ".");
  sh("commit", "-q", "-m", "chore: start");
  const since = sh("rev-parse", "HEAD");
  writeFileSync(join(dir, "b.txt"), "2\n");
  sh("add", ".");
  sh("commit", "-q", "-m", "feat: old");
  assert.equal(run(["record", "--skill", "commit", "--repo", dir, "--since", since]).record.outcome, "unknown");
});

check("create-pr: a PR record that does not match this run is unknown (other head, created before the run, no new commit)", () => {
  const repo = repoWithCommit("feat: one");
  const unknown = (overrides, options) => run(prCall(overrides, { repo, ...options })).record.outcome;
  assert.equal(unknown({ headRefOid: "f".repeat(40) }), "unknown", "the PR head is not this checkout's HEAD");
  assert.equal(unknown({ createdAt: new Date(Date.now() - 3600000).toISOString() }), "unknown", "the PR was created before the run");
  assert.equal(unknown({ createdAt: "yesterday" }), "unknown");
  assert.equal(unknown({ headRefOid: "abc" }), "unknown");
  const sameAsStart = ["record", "--skill", "create-pr", "--pr-json", prCall({ headRefOid: sinceOf(repo) }, { repo })[4], "--repo", repo, "--since", git(repo, "rev-parse", "HEAD")];
  assert.equal(run(sameAsStart).record.outcome, "unknown", "no commit was made after the start sha");
  assert.equal(unknown({}), "pass");
});

check("review-pr: a review with no anchor in the diff (praise only, or no findings) is unknown, never a pass", () => {
  assert.equal(reviewOutcome("**Verdict:** approve\n- praise: looks good\n"), "unknown");
  assert.equal(reviewOutcome("Verdict: approve\n"), "unknown");
  assert.equal(reviewOutcome("## Verdict: approve\n- praise: src/app.js:11 nicely done\n"), "pass");
});

// M5: a repeated withdrawal changes nothing.
check("a second withdrawal is a real no-op: the outcomes file keeps its inode and mtime, no receipt is added", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  run(commitArgs(repo), { analytics });
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  const file = join(analytics, "skill-outcomes.jsonl");
  const before = statSync(file);
  const receipts = readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8");
  const wait = Date.now() + 30;
  while (Date.now() < wait) { /* let a rewrite show as a newer mtime */ }
  assert.equal(run(["setting", "set", "off"], { analytics }).status, 0);
  const after = statSync(file);
  assert.equal(after.ino, before.ino, "the outcomes file was replaced");
  assert.equal(after.mtimeMs, before.mtimeMs, "the outcomes file was rewritten");
  assert.equal(readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8"), receipts);
});

check("withdrawal on a machine that never opted in creates nothing", () => {
  const home = emptyHome();
  assert.equal(run(["setting", "set", "off"], { env: inHome(home) }).status, 0);
  assert.deepEqual(readdirSync(home), []);
});

// SHOULD: preexisting files.
check("a preexisting outcomes file with loose permissions is tightened before a row is appended", () => {
  const analytics = scratch("analytics");
  chmodSync(analytics, 0o755);
  grant(analytics);
  const file = join(analytics, "skill-outcomes.jsonl");
  writeFileSync(file, "");
  chmodSync(file, 0o644);
  const repo = repoWithCommit("feat: one");
  run(commitArgs(repo), { analytics });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(rowsIn(analytics).length, 1);
});

check("the docs describe the terminal check as friction, not proof of a person", () => {
  const configure = readFileSync(join(ROOT_DIR, "src/skills/setup/references/configure/guide.md"), "utf8");
  assert.equal(/cannot do it/i.test(configure), false, "configure still claims an agent cannot opt in");
  assert.match(configure, /interactive terminal/);
  assert.match(readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8"), /not proof that a person/i);
});


// ---- Opus round 2 on 636b5244 ----
check("consent checks need a pseudo terminal on this machine (this check never skips)", () => {
  const result = runTty(["setting", "get"]);
  assert.equal(result.status, 0, `no pseudo terminal is available here (${String(result.stdout).slice(0, 80)}), so the consent checks cannot run`);
  assert.match(result.stdout, /"share"/);
});

check("git does not run a signature program named in the REPO config either (control: plain git log does)", () => {
  const keyDir = scratch("repokey");
  const key = join(keyDir, "key");
  const made = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  if (made.error) { console.log("  (ssh-keygen not available, skipped)"); return; }
  const marker = join(keyDir, "marker");
  const shim = shellScript(keyDir, "shim.sh", `echo called >> "${marker}"\nexec ssh-keygen "$@"`);
  writeFileSync(join(keyDir, "allowed"), "");
  const repo = scratch("repocfg");
  const sh = (args, env = process.env) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  sh(["init", "-q", "-b", "main"]);
  for (const [k, v] of [["log.showSignature", "true"], ["gpg.format", "ssh"], ["gpg.ssh.program", shim], ["gpg.ssh.allowedSignersFile", join(keyDir, "allowed")], ["user.signingkey", `${key}.pub`]]) sh(["config", k, v]);
  writeFileSync(join(repo, "s.txt"), "s\n");
  sh(["add", "."]);
  sh(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "chore: start"]);
  const since = sh(["rev-parse", "HEAD"]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  sh(["add", "."]);
  sh(["commit", "-q", "-S", "-m", "feat: signed"]);
  rmSync(marker, { force: true });
  spawnSync("git", ["log", "-1"], { cwd: repo, encoding: "utf8" });
  assert.equal(existsSync(marker), true, "the control never started the program, so the check below proves nothing");
  rmSync(marker);
  assert.equal(run(["record", "--skill", "commit", "--repo", repo, "--since", since]).record.outcome, "pass");
  assert.equal(existsSync(marker), false, "the recorder made git run a program named in repo config");
});

check("withdrawal with an unreadable setting file still turns recording off", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  run(commitArgs(repo), { analytics });
  const setting = join(analytics, "outcomes-setting.json");
  chmodSync(setting, 0o000);
  const result = run(["setting", "set", "off"], { analytics });
  assert.equal(result.status, 0, result.stderr);
  if (existsSync(setting)) chmodSync(setting, 0o600);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off", "the file still says seats once it is readable again");
  assert.equal(rowsIn(analytics).length, 0);
  run(commitArgs(repo), { analytics });
  assert.equal(rowsIn(analytics).length, 0, "recording continued after the withdrawal");
});

check("review-pr: text inside a code fence is not a review; praise outside the diff fails; the basis says the caller supplied the files", () => {
  assert.equal(reviewOutcome("Example:\n```\n**Verdict:** approve\n- issue: src/app.js:11 the guard\n```\n"), "fail");
  assert.equal(reviewOutcome("## Verdict: approve\n- praise: nowhere.js:999 nice\n- issue: src/app.js:11 the guard\n"), "fail");
  const dir = scratch("rp");
  const record = run(["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", GOOD_VERDICT), "--diff", write(dir, "d.diff", DIFF)]).record;
  assert.equal(record.outcome, "pass");
  assert.equal(record.basis, "caller_supplied");
});

check("commit: every commit from the start sha to HEAD is graded, not only HEAD", () => {
  const repo = repoWithCommit("feat: one");
  const middle = (message, file, content) => { writeFileSync(join(repo, file), content); git(repo, "add", "."); git(repo, "commit", "-q", "-m", message); };
  const args = ["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)];
  assert.equal(run(args).record.outcome, "pass");
  middle("wip lol", "m.txt", "m\n");
  middle("fix: tidy", "n.txt", "n\n");
  assert.equal(run(args).record.outcome, "fail", "a non-conventional commit in the middle of the range passed");
  const tokenRepo = repoWithCommit("feat: one");
  const planted = "ghp_" + "a".repeat(36);
  writeFileSync(join(tokenRepo, "k.txt"), `key=${planted}\n`);
  git(tokenRepo, "add", ".");
  git(tokenRepo, "commit", "-q", "-m", "feat: add config");
  writeFileSync(join(tokenRepo, "z.txt"), "z\n");
  git(tokenRepo, "add", ".");
  git(tokenRepo, "commit", "-q", "-m", "fix: tidy");
  assert.equal(run(["record", "--skill", "commit", "--repo", tokenRepo, "--since", sinceOf(tokenRepo)]).record.outcome, "fail", "a token in a middle commit passed");
});

check("write-prd: a document whose headings sit inside an HTML comment is not a PRD", () => {
  const dir = scratch("prd");
  assert.equal(run(["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", `<!--\n${prd(HEADINGS)}-->\n`)]).record.outcome, "fail");
});

check("the analytics skill tells the model never to run the opt-in or to open a terminal for it", () => {
  const skill = readFileSync(join(ROOT_DIR, "src/skills/analytics/SKILL.md"), "utf8");
  assert.match(skill, /never run `setting set seats`/i);
  const reference = readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8");
  assert.match(reference, /HEAD only|every commit/i);
  assert.match(reference, /caller picks the repo/i);
  assert.match(reference, /lines that are not JSON are kept/i);
});


// ---- Opus LAND on c82a0175: cheap SHOULDs and NITs ----
check("the lock re-read is pinned: a setting switched off while a record waits means no row, even with the old receipt in place", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  run(commitArgs(repo), { analytics });
  assert.equal(rowsIn(analytics).length, 1);
  const raced = JSON.parse(spawnSync(process.execPath, [raceFixture, analytics, SCRIPT, ...commitArgs(repo), "--started-ms", String(Date.now() - 120000)], {
    encoding: "utf8", env: { ...process.env, ORK_TEST_RACE_ACTION: "setting-off-no-receipt" },
  }).stdout);
  assert.equal(raced.code, 0);
  assert.equal(raced.rowsAfter, 1, "a row was stored although the setting was off when the lock was taken");
  assert.equal(JSON.parse(raced.stdout).consent_version, null, "the printed record claimed a consent that was no longer active");
});

check("review-pr: an indented code block or an indented fence is not a review", () => {
  const four = "Notes:\n    Verdict: approve\n    - issue: src/app.js:11 x\n";
  const fenceIndented = "Example:\n   ```\n   **Verdict:** approve\n   - issue: src/app.js:11 the guard\n   ```\n";
  const tab = "Notes:\n\t**Verdict:** approve\n\t- issue: src/app.js:11 x\n";
  for (const text of [four, fenceIndented, tab]) assert.notEqual(reviewOutcome(text), "pass", JSON.stringify(text).slice(0, 60));
  assert.equal(reviewOutcome("**Verdict:** request-changes\n- **issue**: src/app.js:11 the guard is missing\n"), "pass", "a plain review must still pass");
});

check("the outcomes reference carries a runnable example: started-ms on every record command and the full create-pr inputs", () => {
  const doc = readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8");
  const commands = doc.split("\n").filter((line) => /outcomes\.mjs" record /.test(line));
  assert.equal(commands.length, 4);
  for (const line of commands) assert.match(line, /--started-ms/, line);
  assert.match(commands.find((line) => /create-pr/.test(line)), /--repo .*--since/);
  for (const field of ["number", "title", "state", "url", "headRefOid", "createdAt"]) assert.match(doc, new RegExp(`\\b${field}\\b`));
  assert.equal(/started-ms[^\n]*optional|optional[^\n]*started-ms/i.test(doc), false, "started-ms is still called optional");
});

check("the docs tell a model never to write the receipt or setting files, and that tty_typed does not prove a person", () => {
  const skill = readFileSync(join(ROOT_DIR, "src/skills/analytics/SKILL.md"), "utf8");
  const reference = readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8");
  for (const text of [skill, reference]) assert.match(text, /never (write|edit)[^\n]*outcomes-setting\.json[^\n]*outcomes-consent\.jsonl/i);
  assert.match(reference, /tty_typed[^\n]*not proof/i);
});

check("loose permissions on preexisting consent and setting files are tightened before they are written", () => {
  const analytics = scratch("analytics");
  chmodSync(analytics, 0o755);
  for (const name of ["outcomes-consent.jsonl", "outcomes-setting.json"]) {
    writeFileSync(join(analytics, name), "");
    chmodSync(join(analytics, name), 0o644);
  }
  assert.equal(grant(analytics).status, 0);
  for (const name of ["outcomes-consent.jsonl", "outcomes-setting.json"]) assert.equal(statSync(join(analytics, name)).mode & 0o777, 0o600, name);
});

check("a lock that stays held still prints the grade on stdout before the command fails", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  writeFileSync(join(analytics, "outcomes.lock"), "held\n");
  const blocked = run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "300" } });
  assert.notEqual(blocked.status, 0);
  assert.equal(blocked.record?.outcome, "pass", "the grade was lost");
  assert.equal(blocked.record?.consent_version, null, "nothing was stored, so no consent may be claimed");
  assert.equal(rowsIn(analytics).length, 0);
});

check("running the script through a symlinked path still runs it (the main guard compares real paths)", () => {
  const dir = scratch("link");
  const link = join(dir, "outcomes-link.mjs");
  spawnSync("ln", ["-s", SCRIPT, link]);
  const result = spawnSync(process.execPath, [link, "setting", "get"], { encoding: "utf8", env: { ...process.env, ORK_ANALYTICS_DIR: scratch("analytics") } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"share":"off"/);
});


// ---- Codex delta on c82a0175 ----
const sinceMs = () => String(Date.now() - 120000);

// M3: a live lock owner is never robbed by age.
check("a lock held by a LIVE process is never broken, however old it is", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  const lock = join(analytics, "outcomes.lock");
  writeFileSync(lock, `${process.pid}:owner\n`);
  const old = new Date(Date.now() - 3600000);
  utimesSync(lock, old, old);
  const blocked = run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "300" } });
  assert.notEqual(blocked.status, 0, "a live owner's lock was broken");
  assert.equal(rowsIn(analytics).length, 0);
  assert.equal(readFileSync(lock, "utf8"), `${process.pid}:owner\n`, "the lock was removed or replaced");
});

check("a lock whose owner process is gone is broken at once, even when it is fresh", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(analytics, "outcomes.lock"), lockRecord(dead));
  assert.equal(run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "2000" } }).status, 0);
  assert.equal(rowsIn(analytics).length, 1);
  assert.equal(existsSync(join(analytics, "outcomes.lock")), false);
});

check("a missing grant takes no lock and leaves the analytics directory as it was", () => {
  const analytics = scratch("analytics");
  writeFileSync(join(analytics, "outcomes-setting.json"), JSON.stringify({ share: "seats", install_id: "x".repeat(36), seat: "abc" }));
  const repo = repoWithCommit("feat: one");
  const before = { names: readdirSync(analytics).sort(), mtime: statSync(analytics).mtimeMs };
  const wait = Date.now() + 30;
  while (Date.now() < wait) { /* let a change show as a newer mtime */ }
  run(commitArgs(repo), { analytics });
  assert.deepEqual(readdirSync(analytics).sort(), before.names);
  assert.equal(statSync(analytics).mtimeMs, before.mtime, "the directory was modified (a lock was created and removed)");
});

// M4a: a PR that cannot be shown to exist stays unknown.
check("create-pr: a local-only checkout, a remote for another repo, or no remote-tracking ref at the head is unknown", () => {
  const outcome = (overrides, options) => run(prCall(overrides, options)).record.outcome;
  assert.equal(outcome({}), "pass", "control: remote and remote-tracking ref match");
  assert.equal(outcome({}, { remote: null }), "unknown", "no remote at all (the reviewer's fixture)");
  assert.equal(outcome({}, { remote: "https://github.com/other/repo.git" }), "unknown", "the remote is another repository");
  assert.equal(outcome({}, { pushed: false }), "unknown", "the head was never pushed");
  assert.equal(outcome({}, { remote: "git@github.com:o/r.git" }), "pass", "an ssh style remote url for the same repo");
});

// M4b: the start of the run must be a real millisecond time, rejected before conversion.
check("a missing, empty or tiny start of the run is rejected before it becomes 0 or 1 ms", () => {
  const dir = scratch("oldrepo2");
  const env = { ...process.env, GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" };
  const sh = (...args) => { const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  sh("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "1\n");
  sh("add", ".");
  sh("commit", "-q", "-m", "chore: start");
  const since = sh("rev-parse", "HEAD");
  writeFileSync(join(dir, "b.txt"), "2\n");
  sh("add", ".");
  sh("commit", "-q", "-m", "feat: old");
  const base = ["record", "--skill", "commit", "--repo", dir, "--since", since];
  assert.equal(run([...base, "--started-ms", sinceMs()]).record.outcome, "unknown", "control: the real start time");
  assert.equal(run([...base, "--started-ms"]).record.outcome, "unknown", "a flag with no value became 1 ms");
  assert.equal(run([...base, "--started-ms", ""]).record.outcome, "unknown", "an empty value became 0 ms");
  assert.equal(run([...base, "--started-ms", "1000"]).record.outcome, "unknown", "a tiny value was accepted");
  assert.equal(run([...base, "--started-ms", "1e12"]).record.outcome, "unknown");
  assert.equal(run([...base, "--started-ms", "17652960000"]).record.outcome, "unknown", "seconds instead of milliseconds");
});

// M4c: every commit in the range is scanned, not the endpoint diff.
check("commit: a token added in one commit and removed in the next is still a fail", () => {
  const repo = repoWithCommit("feat: one");
  const planted = "ghp_" + "b".repeat(36);
  writeFileSync(join(repo, "k.txt"), `key=${planted}\n`);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "feat: add config");
  writeFileSync(join(repo, "k.txt"), "key=removed\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "fix: remove the key");
  assert.equal(run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)]).record.outcome, "fail");
  const clean = repoWithCommit("feat: one");
  writeFileSync(join(clean, "k.txt"), "key=ok\n");
  git(clean, "add", ".");
  git(clean, "commit", "-q", "-m", "fix: tidy");
  assert.equal(run(["record", "--skill", "commit", "--repo", clean, "--since", sinceOf(clean)]).record.outcome, "pass", "control: a clean range passes");
  const removing = repoWithCommit("feat: one");
  writeFileSync(join(removing, "k.txt"), `key=${planted}\n`);
  git(removing, "add", ".");
  git(removing, "commit", "-q", "-m", "feat: add config");
  const tail = git(removing, "rev-parse", "HEAD");
  writeFileSync(join(removing, "k.txt"), "key=removed\n");
  git(removing, "add", ".");
  git(removing, "commit", "-q", "-m", "fix: remove the key");
  assert.equal(run(["record", "--skill", "commit", "--repo", removing, "--since", tail]).record.outcome, "pass", "a commit that only REMOVES a token is not a fail");
});

check("the default setting output is documented with the recording field", () => {
  const doc = readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8");
  assert.match(doc, /\{"share":"off","recording":false\}/);
  assert.equal(JSON.stringify(run(["setting", "get"]).record), '{"share":"off","recording":false}');
});


check("release removes only a lock this process wrote: a lock replaced by another owner is left alone", () => {
  const dir = scratch("own-lock");
  const lock = join(dir, "outcomes.lock");
  withLock(dir, () => {});
  assert.equal(existsSync(lock), false, "control: a normal release removes the lock");
  withLock(dir, () => writeFileSync(lock, "999999999:someone-else\n"));
  assert.equal(existsSync(lock), true, "release removed a lock that belongs to another owner");
  assert.equal(readFileSync(lock, "utf8"), "999999999:someone-else\n");
});

// ---- Codex round 4 on 0bfb33df ----
const PLANTED = "ghp_" + "a".repeat(36);

// M1: the previous release wrote the owner as a bare pid. That is an owner too, and a live one is never robbed.
check("a lock written by the previous release (bare pid, live owner) is never broken, however old it is", () => {
  for (const content of [`${process.pid}\n`, `${process.pid}`]) {
    const analytics = scratch("analytics");
    const repo = repoWithCommit("feat: one");
    grant(analytics);
    const lock = join(analytics, "outcomes.lock");
    writeFileSync(lock, content);
    const old = new Date(Date.now() - 3600000);
    utimesSync(lock, old, old);
    const blocked = run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "300" } });
    assert.notEqual(blocked.status, 0, `a live bare-pid lock ${JSON.stringify(content)} was broken`);
    assert.equal(rowsIn(analytics).length, 0);
    assert.equal(readFileSync(lock, "utf8"), content, "the lock was removed or replaced");
  }
});

check("a bare-pid lock whose owner is gone is broken at once (control)", () => {
  const analytics = scratch("analytics");
  const repo = repoWithCommit("feat: one");
  grant(analytics);
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(analytics, "outcomes.lock"), `${dead}\n`);
  assert.equal(run(commitArgs(repo), { analytics, env: { ORK_OUTCOMES_LOCK_WAIT_MS: "2000" } }).status, 0);
  assert.equal(rowsIn(analytics).length, 1);
});

// M3: thirteen digits is the shape; the value must also be a real time (not epoch zero).
check("a start of thirteen zeros, or any 13 digits below the year 2001, is rejected", () => {
  const dir = scratch("oldrepo3");
  const env = { ...process.env, GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" };
  const sh = (...args) => { const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  sh("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "1\n");
  sh("add", ".");
  sh("commit", "-q", "-m", "chore: start");
  const since = sh("rev-parse", "HEAD");
  writeFileSync(join(dir, "b.txt"), "2\n");
  sh("add", ".");
  sh("commit", "-q", "-m", "feat: old");
  const base = ["record", "--skill", "commit", "--repo", dir, "--since", since];
  assert.equal(run([...base, "--started-ms", "0000000000000"]).record.outcome, "unknown", "epoch zero was accepted");
  assert.equal(run([...base, "--started-ms", "0000000000001"]).record.outcome, "unknown");
  assert.equal(run([...base, "--started-ms", "0999999999999"]).record.outcome, "unknown", "a 13 digit number below 1e12");
  assert.equal(run([...base, "--started-ms", "1577836800000"]).record.outcome, "pass", "control: a real start before the commit");
});

// M4: parse the patch by hunk, not by line prefix, and look inside merge commits.
check("commit: a source line that starts with ++ and holds a token is still a fail", () => {
  const repo = repoWithCommit("feat: one");
  writeFileSync(join(repo, "k.js"), `++counter; const key = "${PLANTED}";\n`);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "feat: add counter");
  assert.equal(run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)]).record.outcome, "fail", "the ++ line was read as a patch header");
  const plain = repoWithCommit("feat: one");
  writeFileSync(join(plain, "k.js"), "++counter; const key = 1;\n");
  git(plain, "add", ".");
  git(plain, "commit", "-q", "-m", "feat: add counter");
  assert.equal(run(["record", "--skill", "commit", "--repo", plain, "--since", sinceOf(plain)]).record.outcome, "pass", "control: the same line without a token");
});

function mergeRepo(resolution) {
  const repo = repoWithCommit("feat: one");
  git(repo, "checkout", "-q", "-b", "side");
  writeFileSync(join(repo, "side.txt"), "side\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "feat: side work");
  git(repo, "checkout", "-q", "planted-branch-name");
  writeFileSync(join(repo, "main.txt"), "main\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "feat: main work");
  git(repo, "merge", "-q", "--no-ff", "--no-commit", "side");
  if (resolution) writeFileSync(join(repo, "k.txt"), resolution);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "feat: merge side work");
  return repo;
}
check("commit: a token that first appears in a merge commit is a fail", () => {
  const repo = mergeRepo(`key=${PLANTED}\n`);
  assert.equal(run(["record", "--skill", "commit", "--repo", repo, "--since", sinceOf(repo)]).record.outcome, "fail", "a merge commit's own change was not scanned");
  const clean = mergeRepo("key=ok\n");
  assert.equal(run(["record", "--skill", "commit", "--repo", clean, "--since", sinceOf(clean)]).record.outcome, "pass", "control: a merge with clean content");
  const bare = mergeRepo(null);
  assert.equal(run(["record", "--skill", "commit", "--repo", bare, "--since", sinceOf(bare)]).record.outcome, "pass", "control: a merge with no resolution");
});

// M2: the grade says what it did not check.
check("create-pr and review-pr grades say the PR or review was not verified; a commit grade does not", () => {
  const repo = repoWithCommit("feat: one");
  const commit = run(commitArgs(repo));
  assert.doesNotMatch(commit.stderr, /caller_supplied/);
  const pr = run(prCall({}));
  assert.equal(pr.record.outcome, "pass");
  assert.match(pr.stderr, /caller_supplied.*(not verified|did not verify)/i);
  const doc = readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8");
  assert.match(doc, /nonexistent PR|PR that does not exist|does not prove (that )?the PR exists/i, "outcomes.md does not state that a pass does not prove the PR exists");
});

check("review-pr: an added source line that looks like a file header does not move the later hunks to another file", () => {
  const diff = [
    "diff --git a/src/app.js b/src/app.js",
    "--- a/src/app.js",
    "+++ b/src/app.js",
    "@@ -10,2 +10,3 @@ function x() {",
    " context",
    "+++ b/docs/x.md",
    " context",
    "@@ -30,1 +31,2 @@ function y() {",
    " context",
    "+added",
  ].join("\n");
  assert.equal(reviewOutcome("## Verdict: request-changes\n- issue (blocking): src/app.js:32 the guard is missing\n", diff), "pass", "a later hunk was attributed to the wrong file");
  assert.equal(reviewOutcome("## Verdict: request-changes\n- issue (blocking): docs/x.md:32 the guard is missing\n", diff), "fail", "the fake header was believed");
});

// #5699 item 1: a branch ref can carry any PR number, a nonexistent one included. Without the fetched pull ref for
// that number, at the head, under a remote for the PR's repository, the grade stays unknown.
check("create-pr: a PR number with no fetched pull ref is unknown, never a pass (#5699)", () => {
  const repo = repoWithCommit("feat: one");
  const outcome = (overrides, options) => run(prCall(overrides, { repo, ...options })).record.outcome;
  assert.equal(outcome({ number: 41, url: "https://github.com/o/r/pull/41" }, { pullRef: false }), "unknown", "a nonexistent PR number graded on a branch ref alone");
  git(repo, "update-ref", "refs/ork-pr/origin/40/head", git(repo, "rev-parse", "HEAD"));
  assert.equal(outcome({ number: 42, url: "https://github.com/o/r/pull/42" }, { pullRef: false }), "unknown", "the pull ref for another PR number counts");
  assert.equal(outcome({ title: "Update stuff", number: 43, url: "https://github.com/o/r/pull/43" }, { pullRef: false }), "unknown", "a bad title on an unproven PR is not a fail either");
  assert.equal(outcome({ number: 41, url: "https://github.com/o/r/pull/41" }), "pass", "control: the fetched pull ref at the head passes");
});

check("create-pr: a pull ref at another commit, or under another repository's remote, is not evidence (#5699)", () => {
  const repo = repoWithCommit("feat: one");
  git(repo, "remote", "add", "origin", "https://github.com/o/r.git");
  git(repo, "remote", "add", "fork", "https://github.com/someone/else.git");
  git(repo, "update-ref", "refs/ork-pr/origin/7/head", sinceOf(repo));
  git(repo, "update-ref", "refs/ork-pr/fork/7/head", git(repo, "rev-parse", "HEAD"));
  const args = prCall({ number: 7, url: "https://github.com/o/r/pull/7" }, { repo, pullRef: false });
  assert.equal(run(args).record.outcome, "unknown");
});

// #5699 (review round 2): every lock race is reproduced with a seam that pauses one waiter at the unsafe point.
// The fixture counts how many waiters were inside the lock at once from the order of the enter and exit lines.
function lockRace(scenario) {
  const dir = scratch("analytics");
  const result = spawnSync(process.execPath, [join(here, "fixtures/outcome-recorder-stale-break.mjs"), "drive", dir, scenario], {
    encoding: "utf8", env: { ...process.env, OUTCOMES_SCRIPT: SCRIPT },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split("\n").pop());
}
for (const [scenario, waiters, what] of [
  ["judge-pause", 2, "a waiter paused after judging a lock stale removed the lock its successor took"],
  ["break-pause", 2, "a waiter broke a stale lock while another held the breaker for it"],
  ["link-pause", 2, "a waiter paused before its record reached the lock path entered beside the holder"],
  ["dead-breaker", 1, "a breaker left by a dead breaker blocked the stale lock for good"],
  ["swarm", 4, "four waiters with random pauses in every seam overlapped"],
]) {
  check(`lock race ${scenario}: 0 overlaps, every waiter runs once, nothing left behind (#5699)`, () => {
    const report = lockRace(scenario);
    assert.deepEqual(report.codes, Array(waiters).fill(0), JSON.stringify(report));
    assert.equal(report.most, 1, `${what}: ${JSON.stringify(report.order)}`);
    assert.equal(report.sections, waiters, JSON.stringify(report.order));
    assert.deepEqual(report.left, [], "a lock, breaker or temp file was left behind");
  });
}

check("lock: a breaker whose owner is alive is respected however old it is; a dead owner's breaker is broken at once", () => {
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim();
  const dir = scratch("analytics");
  const lock = join(dir, "outcomes.lock");
  const stale = lockRecord(dead);
  writeFileSync(lock, stale);
  const breaker = `${lock}.break-${createHash("sha256").update(stale).digest("hex").slice(0, 32)}`;
  writeFileSync(breaker, lockRecord(process.pid, { token: "00000000-0000-4000-8000-000000000001" }));
  const old = new Date(Date.now() - 3600000);
  utimesSync(breaker, old, old);
  const saved = process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
  process.env.ORK_OUTCOMES_LOCK_WAIT_MS = "300";
  try {
    assert.throws(() => withLock(dir, () => "ran"), /lock/, "a live owner's breaker was ignored because it was old");
    assert.equal(readFileSync(lock, "utf8"), stale);
    writeFileSync(breaker, lockRecord(dead, { token: "00000000-0000-4000-8000-000000000001" }));
    assert.equal(withLock(dir, () => "ran"), "ran", "a dead owner's breaker blocked the break");
    assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("outcomes.lock")), []);
  } finally {
    if (saved === undefined) delete process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
    else process.env.ORK_OUTCOMES_LOCK_WAIT_MS = saved;
  }
});

check("lock: the wait deadline is monotonic, a wall clock jump neither ends nor extends it", () => {
  const dir = scratch("analytics");
  writeFileSync(join(dir, "outcomes.lock"), `${process.pid}:00000000-0000-4000-8000-000000000000:-\n`);
  const saved = { wait: process.env.ORK_OUTCOMES_LOCK_WAIT_MS, now: Date.now };
  process.env.ORK_OUTCOMES_LOCK_WAIT_MS = "400";
  let jump = 0;
  Date.now = () => saved.now() + (jump += 3600000);
  const began = performance.now();
  try {
    assert.throws(() => withLock(dir, () => "ran"), /lock/);
  } finally {
    Date.now = saved.now;
    if (saved.wait === undefined) delete process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
    else process.env.ORK_OUTCOMES_LOCK_WAIT_MS = saved.wait;
  }
  assert.ok(performance.now() - began >= 380, "the wait ended early when the wall clock jumped forward");
});

// On Linux a pid is tied to its process by the boot id and the start time recorded with it, so a pid reused by
// another process does not keep a dead owner's lock. Elsewhere there is no such nonce and the lock fails closed.
check("lock: a live pid with another process's start nonce is stale on Linux, held elsewhere; the right nonce is held", () => {
  const dir = scratch("analytics");
  const lock = join(dir, "outcomes.lock");
  const saved = process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
  process.env.ORK_OUTCOMES_LOCK_WAIT_MS = "300";
  try {
    writeFileSync(lock, lockRecord(process.pid, { nonce: "00000000-0000-0000-0000-000000000000.1" }));
    if (process.platform === "linux") {
      assert.equal(withLock(dir, () => "ran"), "ran", "a reused pid kept a dead owner's lock");
      const stat = readFileSync("/proc/self/stat", "utf8");
      const nonce = `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}.${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`;
      const live = lockRecord(process.pid, { nonce });
      writeFileSync(lock, live);
      assert.throws(() => withLock(dir, () => "ran"), /lock/, "the live owner's lock was broken");
      assert.equal(readFileSync(lock, "utf8"), live);
    } else {
      assert.throws(() => withLock(dir, () => "ran"), /lock/, "without a nonce a live pid must fail closed");
    }
  } finally {
    if (saved === undefined) delete process.env.ORK_OUTCOMES_LOCK_WAIT_MS;
    else process.env.ORK_OUTCOMES_LOCK_WAIT_MS = saved;
  }
});

// #5699 (review round 2, finding 3): the reviewer's fixture. A plain `git fetch` of branches named `topic` and
// `pull/999999/head` puts refs/remotes/origin/pull/999999/head at the head; that is a branch, not a PR, and the
// grade must stay unknown. Control: the fully qualified refs/pull/<n>/head fetched into refs/ork-pr passes.
check("create-pr: a branch named pull/<n>/head from a plain fetch is not a PR ref; refs/ork-pr from refs/pull is (#5699)", () => {
  const repo = repoWithCommit("feat: one");
  const head = git(repo, "rev-parse", "HEAD");
  const bare = scratch("remote");
  git(bare, "init", "-q", "--bare");
  git(repo, "push", "-q", bare, "HEAD:refs/heads/topic", "HEAD:refs/heads/pull/999999/head");
  git(repo, "remote", "add", "origin", "https://github.com/o/r.git");
  const viaBare = ["-c", `url.${bare}.insteadOf=https://github.com/o/r.git`];
  git(repo, ...viaBare, "fetch", "-q", "origin");
  assert.equal(git(repo, "rev-parse", "refs/remotes/origin/pull/999999/head"), head, "control: the plain fetch left the branch ref the old rule accepted");
  const pr = { number: 999999, url: "https://github.com/o/r/pull/999999" };
  assert.equal(run(prCall(pr, { repo, pushed: false, pullRef: false })).record.outcome, "unknown", "a branch named pull/999999/head graded as a PR");
  git(bare, "update-ref", "refs/pull/999999/head", head);
  git(repo, ...viaBare, "fetch", "-q", "origin", "+refs/pull/999999/head*:refs/ork-pr/origin/999999/head*");
  assert.equal(run(prCall(pr, { repo, pushed: false, pullRef: false })).record.outcome, "pass", "control: the fetched PR ref passes");
});

check("outcomes.md keeps the exact limit sentence and the fully qualified fetch command", () => {
  const doc = readFileSync(join(ROOT_DIR, "src/skills/analytics/references/outcomes.md"), "utf8");
  assert.ok(doc.includes("A pass does not prove the PR exists."));
  assert.ok(doc.includes("git fetch origin '+refs/pull/<number>/head*:refs/ork-pr/origin/<number>/head*'"));
  assert.ok(doc.includes("git fetch <remote> '+refs/pull/<number>/head*:refs/ork-pr/<remote>/<number>/head*'"));
  assert.doesNotMatch(doc, /\+refs\/pull\/<number>\/head:refs/, "a refspec without the glob is still documented");
  assert.doesNotMatch(doc, /refs\/remotes\/<remote>\/pull\//);
});

// ---- review round 3 on 41fe26a1 ----
// Finding 1: a refspec source without a glob is expanded like a short name. With refs/pull/<n>/head absent, git falls
// back to refs/tags/refs/pull/<n>/head and refs/heads/refs/pull/<n>/head, so a tag or branch with that literal name
// landed in refs/ork-pr and graded pass. The documented glob refspec matches the literal ref only.
for (const planted of ["refs/heads/refs/pull/999999/head", "refs/tags/refs/pull/999999/head"]) {
  check(`create-pr: a remote ${planted.split("/")[1] === "heads" ? "branch" : "tag"} named refs/pull/<n>/head never reaches refs/ork-pr through the glob refspec`, () => {
    const repo = repoWithCommit("feat: one");
    const head = git(repo, "rev-parse", "HEAD");
    const bare = scratch("remote");
    git(bare, "init", "-q", "--bare");
    git(repo, "push", "-q", bare, `HEAD:${planted}`);
    git(repo, "remote", "add", "origin", "https://github.com/o/r.git");
    git(repo, "update-ref", "refs/remotes/origin/topic", head);
    const viaBare = ["-c", `url.${bare}.insteadOf=https://github.com/o/r.git`];
    const pr = { number: 999999, url: "https://github.com/o/r/pull/999999" };
    // Control for the finding: the refspec without the glob takes the planted ref.
    git(repo, ...viaBare, "fetch", "-q", "--no-tags", "origin", "+refs/pull/999999/head:refs/ork-pr/origin/999999/head");
    assert.equal(git(repo, "rev-parse", "refs/ork-pr/origin/999999/head"), head, "control: the exact refspec no longer falls back, the fixture proves nothing");
    git(repo, "update-ref", "-d", "refs/ork-pr/origin/999999/head");
    git(repo, ...viaBare, "fetch", "-q", "--no-tags", "origin", "+refs/pull/999999/head*:refs/ork-pr/origin/999999/head*");
    assert.equal(git(repo, "for-each-ref", "refs/ork-pr/"), "", "the glob refspec fetched a non-PR ref");
    assert.equal(run(prCall(pr, { repo, pushed: false, pullRef: false })).record.outcome, "unknown", `${planted} graded as a PR`);
    // Passing control: the real refs/pull ref, fetched with the same glob refspec.
    git(bare, "update-ref", "refs/pull/999999/head", head);
    git(repo, ...viaBare, "fetch", "-q", "--no-tags", "origin", "+refs/pull/999999/head*:refs/ork-pr/origin/999999/head*");
    assert.equal(run(prCall(pr, { repo, pushed: false, pullRef: false })).record.outcome, "pass", "control: the real PR ref passes");
  });
}

// Finding 2: on a filesystem without hard links link() fails with one of these codes. The lock falls back to an
// exclusive create, so recording and withdrawal still work; any other failure is a fixed message with no path.
function withoutHardLinks(code, fn) {
  const saved = fs.linkSync;
  fs.linkSync = (from, to) => {
    const error = new Error(`${code}: link '${from}' -> '${to}'`);
    error.code = code;
    throw error;
  };
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    fs.linkSync = saved;
    syncBuiltinESMExports();
  }
}
for (const code of ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS", "EMLINK"]) {
  check(`lock: link() failing with ${code} falls back to an exclusive create; the lock still excludes and is released`, () => {
    const dir = scratch("nolink");
    const lock = join(dir, "outcomes.lock");
    withoutHardLinks(code, () => {
      const inside = withLock(dir, () => {
        assert.match(readFileSync(lock, "utf8"), new RegExp(`^${process.pid}:[0-9a-f-]{36}:`), "the fallback lock does not hold this process's record");
        assert.equal(statSync(lock).mode & 0o777, 0o600);
        // A second taker on the same filesystem must wait and fail, not enter beside the holder.
        assert.throws(() => withWait(200, () => withLock(dir, () => "second")), /another outcomes command holds/);
        return "ran";
      });
      assert.equal(inside, "ran");
    });
    assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("outcomes.lock")), [], "a lock or temp file was left behind");
  });
}

check("lock: any other link() failure is a fixed message with no path, and nothing is left behind", () => {
  const dir = scratch("nolink-eio");
  let message = "";
  withoutHardLinks("EIO", () => {
    try {
      withLock(dir, () => "ran");
    } catch (error) {
      message = error.message;
    }
  });
  assert.equal(message, "outcomes.lock could not be created in the analytics directory; nothing was changed");
  assert.ok(!message.includes(dir), "the message carries the absolute path");
  assert.deepEqual(readdirSync(dir), []);
});

check("withdrawal (`setting set off`) works on a filesystem without hard links", () => {
  const analytics = scratch("analytics");
  writeFileSync(join(analytics, "outcomes-setting.json"), `${JSON.stringify({ share: "seats", install_id: "x".repeat(36), seat: "abc" })}\n`);
  const result = run(["setting", "set", "off"], { analytics, nodeArgs: ["--import", join(here, "fixtures/outcome-recorder-no-hard-links.mjs")] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(readFileSync(join(analytics, "outcomes-setting.json"), "utf8")).share, "off");
  assert.deepEqual(readdirSync(analytics).filter((name) => name.startsWith("outcomes.lock")), []);
  const control = run(["setting", "set", "off"], { analytics: scratch("analytics"), nodeArgs: ["--import", join(here, "fixtures/outcome-recorder-no-hard-links.mjs")] });
  assert.equal(control.status, 0, "control: nothing to withdraw takes no lock");
});

// The fallback writes the record after the create, so a reader can meet it empty or cut short. Neither is a complete
// record and neither is ever judged dead, even when the pid it starts with is gone. The complete record is (control).
check("lock: an empty or cut-short record is held even when its pid is dead; the complete record is broken (control)", () => {
  const dead = deadPidOf();
  const full = lockRecord(dead);
  for (const partial of ["", dead.slice(0, -1), dead, `${dead}:`, full.slice(0, 20), full.slice(0, -1)]) {
    const dir = scratch("partial");
    writeFileSync(join(dir, "outcomes.lock"), partial);
    assert.throws(() => withWait(200, () => withLock(dir, () => "ran")), /another outcomes command holds/, `a partial record ${JSON.stringify(partial)} was judged dead`);
    assert.equal(readFileSync(join(dir, "outcomes.lock"), "utf8"), partial);
  }
  const dir = scratch("partial");
  writeFileSync(join(dir, "outcomes.lock"), full);
  assert.equal(withWait(2000, () => withLock(dir, () => "ran")), "ran", "control: a complete dead record must be broken");
});

// Finding 3: a pid means nothing on another host (a shared or network home) or in another pid namespace (a
// container); that lock is held, never broken. The same dead pid with this host and namespace is broken (control).
check("lock: a dead pid recorded on another host or in another pid namespace is held; on this host it is broken", () => {
  const dead = deadPidOf();
  const otherNs = PID_NS === "-" ? "4026531836" : String(Number(PID_NS) + 1);
  for (const [what, content] of [
    ["another host", lockRecord(dead, { host: HOST_TAG === "0".repeat(16) ? "1".repeat(16) : "0".repeat(16) })],
    ["another pid namespace", lockRecord(dead, { ns: otherNs })],
  ]) {
    const dir = scratch("remote-owner");
    writeFileSync(join(dir, "outcomes.lock"), content);
    assert.throws(() => withWait(200, () => withLock(dir, () => "ran")), /another outcomes command holds/, `a lock from ${what} was broken`);
    assert.equal(readFileSync(join(dir, "outcomes.lock"), "utf8"), content);
  }
  const dir = scratch("remote-owner");
  writeFileSync(join(dir, "outcomes.lock"), lockRecord(dead));
  assert.equal(withWait(2000, () => withLock(dir, () => "ran")), "ran", "control: this host's dead owner must be broken");
});

check("lock: the record names this host and pid namespace, by tag only (no hostname)", () => {
  const dir = scratch("own-record");
  withLock(dir, () => {
    const content = readFileSync(join(dir, "outcomes.lock"), "utf8");
    assert.ok(content.endsWith(`:${HOST_TAG}:${PID_NS}\n`), content);
    assert.ok(!content.includes(hostname()), "the record holds the hostname");
  });
});

// Nit: breakers left by a crashed waiter are swept once the lock is held, only when their owner is dead.
check("lock: a dead owner's leftover breaker is swept after the lock is taken; a live owner's breaker stays", () => {
  const dir = scratch("sweep");
  const deadBreaker = join(dir, `outcomes.lock.break-${"a".repeat(32)}`);
  const liveBreaker = join(dir, `outcomes.lock.break-${"b".repeat(32)}`);
  const remoteBreaker = join(dir, `outcomes.lock.break-${"c".repeat(32)}`);
  writeFileSync(deadBreaker, lockRecord(deadPidOf()));
  writeFileSync(liveBreaker, lockRecord(process.pid));
  writeFileSync(remoteBreaker, lockRecord(deadPidOf(), { host: HOST_TAG === "0".repeat(16) ? "1".repeat(16) : "0".repeat(16) }));
  assert.equal(withLock(dir, () => "ran"), "ran");
  assert.equal(existsSync(deadBreaker), false, "a dead owner's breaker was left behind");
  assert.equal(existsSync(liveBreaker), true, "a live owner's breaker was removed");
  assert.equal(existsSync(remoteBreaker), true, "another host's breaker was removed");
  assert.deepEqual(readdirSync(dir).filter((name) => !name.includes(".break-")), []);
});

// #5841: the busy message must warn that a lock written elsewhere may be live, so nobody removes it by hand.
check("lock: the busy message for another host's record says the owner may run on any host sharing the directory", () => {
  const dir = scratch("busy-message");
  writeFileSync(join(dir, "outcomes.lock"), lockRecord(deadPidOf(), { host: HOST_TAG === "0".repeat(16) ? "1".repeat(16) : "0".repeat(16) }));
  assert.throws(() => withWait(200, () => withLock(dir, () => "ran")), (error) => /if no outcomes command is running on any host sharing this directory, remove /.test(error.message));
});

// #5841: the sweep is housekeeping. Five nested dead breakers make the sweep's own breaker name too long
// (ENAMETOOLONG); that must not fail the locked command, leak a path, or touch a live breaker or the lock itself.
check("lock: a failed breaker sweep does not fail the locked command, leaks no path and removes nothing live", () => {
  const dir = scratch("sweep-fails");
  const nested = (hex) => `outcomes.lock${`.break-${hex.repeat(32)}`.repeat(5)}`;
  const deadNested = join(dir, nested("a"));
  const liveNested = join(dir, nested("b"));
  const deadShort = join(dir, `outcomes.lock.break-${"c".repeat(32)}`);
  writeFileSync(deadNested, lockRecord(deadPidOf()));
  writeFileSync(liveNested, lockRecord(process.pid));
  writeFileSync(deadShort, lockRecord(deadPidOf()));
  let own = null;
  const result = withLock(dir, () => {
    own = readFileSync(join(dir, "outcomes.lock"), "utf8");
    return "ran";
  });
  assert.equal(result, "ran", "the locked command did not run");
  assert.ok(own?.startsWith(`${process.pid}:`), "the lock was not held by this process while the command ran");
  assert.equal(existsSync(join(dir, "outcomes.lock")), false, "the lock was not released");
  assert.equal(existsSync(liveNested), true, "a live owner's breaker was removed");
  assert.equal(existsSync(deadShort), false, "one failing breaker stopped the sweep of the others");
  assert.deepEqual(readdirSync(dir).filter((name) => !name.startsWith("outcomes.lock.break-")), [], "a temp file or lock was left behind");
  // The command's own failure still surfaces, and the sweep's error text (which names a path) never does.
  const failure = (() => {
    try {
      withLock(dir, () => {
        throw new Error("command failed");
      });
    } catch (error) {
      return error;
    }
    return null;
  })();
  assert.equal(failure?.message, "command failed");
});

console.log(`\n${failed === 0 ? "all" : "not all"} outcome-recorder checks passed (${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
