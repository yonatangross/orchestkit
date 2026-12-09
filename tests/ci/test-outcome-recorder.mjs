#!/usr/bin/env node
// `ork:analytics outcomes record` grades one finished skill run on the ARTIFACT it left (a commit, a verdict
// file, a PR record, a PRD file), never on the agent's account of the run, and writes one small record to a
// LOCAL file. This slice has no network code: sending is a later slice behind its own setting.
//
// Both directions are pinned for every grader: a good artifact passes, a bad one fails, and a missing or
// unreadable one is `unknown`, never `pass`. The record is a closed shape, so a planted prompt string, path,
// branch name or sha must never reach the file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "../../src/skills/analytics/scripts/outcomes.mjs");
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

const root = mkdtempSync(join(tmpdir(), "ork-outcomes-"));
let counter = 0;
function scratch(label) {
  counter += 1;
  const dir = join(root, `${label}-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Run the CLI against its own analytics directory so a test never touches a real one.
function run(args, { analytics = scratch("analytics"), env = {}, nodeArgs = [] } = {}) {
  const result = spawnSync(process.execPath, [...nodeArgs, SCRIPT, ...args], {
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
}

function repoWithCommit(message, file = "a.txt", content = "hello\n") {
  const dir = scratch("repo");
  git(dir, "init", "-q", "-b", "planted-branch-name");
  writeFileSync(join(dir, file), content);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", message);
  return dir;
}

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

function write(dir, name, text) {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

// ---- commit ----
check("commit: a Conventional Commit with a clean patch passes", () => {
  const repo = repoWithCommit("feat(core): add the thing");
  const { status, record } = run(["record", "--skill", "commit", "--repo", repo]);
  assert.equal(status, 0);
  assert.equal(record.outcome, "pass");
  assert.equal(record.basis, "artifact_check");
  assert.equal(record.grader, "code");
});

check("commit: a message that is not a Conventional Commit fails", () => {
  const repo = repoWithCommit("wip stuff");
  assert.equal(run(["record", "--skill", "commit", "--repo", repo]).record.outcome, "fail");
});

check("commit: a token shape in the patch fails the secret scan", () => {
  const planted = "ghp_" + "a".repeat(36);
  const repo = repoWithCommit("feat: add config", "cfg.txt", `key=${planted}\n`);
  assert.equal(run(["record", "--skill", "commit", "--repo", repo]).record.outcome, "fail");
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
  const record = run(["record", "--skill", "create-pr", "--pr-json", write(dir, "pr.json", JSON.stringify({ title: "feat(core): add the thing", state: "OPEN" }))]).record;
  assert.equal(record.outcome, "pass");
});

check("create-pr: a title over 72 characters fails", () => {
  const dir = scratch("pr");
  const title = "feat: " + "x".repeat(80);
  assert.equal(run(["record", "--skill", "create-pr", "--pr-json", write(dir, "pr.json", JSON.stringify({ title, state: "OPEN" }))]).record.outcome, "fail");
});

check("create-pr: a title that is not conventional fails", () => {
  const dir = scratch("pr");
  assert.equal(run(["record", "--skill", "create-pr", "--pr-json", write(dir, "pr.json", JSON.stringify({ title: "Update stuff", state: "OPEN" }))]).record.outcome, "fail");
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
const prd = (names) => names.map((name, index) => `## ${index + 1}. ${name}\ntext\n`).join("\n");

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
  const result = run(["record", "--skill", "commit", "--repo", repo], { analytics });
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
  run(["record", "--skill", "commit", "--repo", repo], { analytics });
  run(["record", "--skill", "commit", "--repo", repo], { analytics });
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
  const record = run(["record", "--skill", "commit", "--repo", repo, "--started-ms", "1000", "--ended-ms", "31000"]).record;
  assert.equal(record.duration_bucket, "<1m");
  assert.equal("duration_ms" in record, false);
});

check("a cc version that is not a plain version is dropped, not stored", () => {
  const repo = repoWithCommit("feat: one");
  const record = run(["record", "--skill", "commit", "--repo", repo, "--cc-version", "2.1.340 /Users/me/secret"]).record;
  assert.equal(record.cc_version, null);
});

// ---- the setting, consent and withdrawal ----
check("the share setting is off by default", () => {
  const result = run(["setting", "get"]);
  assert.equal(result.record.share, "off");
});

check("turning sharing on without the explicit confirm flag changes nothing and writes no receipt", () => {
  const analytics = scratch("analytics");
  const result = run(["setting", "set", "seats"], { analytics });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Share skill results with OrchestKit/);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "off");
  assert.equal(existsSync(join(analytics, "outcomes-consent.jsonl")), false);
});

check("turning sharing on with --yes writes the setting and one consent receipt", () => {
  const analytics = scratch("analytics");
  const result = run(["setting", "set", "seats", "--yes"], { analytics });
  assert.equal(result.status, 0);
  assert.equal(run(["setting", "get"], { analytics }).record.share, "seats");
  const receipts = readFileSync(join(analytics, "outcomes-consent.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].event, "granted");
  assert.equal(receipts[0].purpose, "skill-outcomes");
  assert.equal(receipts[0].method, "setting");
  assert.match(receipts[0].consent_version, /^[0-9a-f]{16}$/);
});

check("turning sharing off writes a withdrawal row and the setting reads off", () => {
  const analytics = scratch("analytics");
  run(["setting", "set", "seats", "--yes"], { analytics });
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

check("the seat label is stored only in seats mode", () => {
  const repo = repoWithCommit("feat: one");
  const off = run(["record", "--skill", "commit", "--repo", repo, "--seat", "abc"]).record;
  assert.equal("seat" in off, false);
  const analytics = scratch("analytics");
  run(["setting", "set", "seats", "--yes"], { analytics });
  const on = run(["record", "--skill", "commit", "--repo", repo, "--seat", "abc"], { analytics }).record;
  assert.equal(on.seat, "abc");
  assert.match(on.consent_version, /^[0-9a-f]{16}$/);
});

// ---- no network code, and none reached at run time ----
check("the recorder source imports no network module", () => {
  const source = readFileSync(SCRIPT, "utf8");
  for (const banned of ["node:http", "node:https", "node:net", "node:tls", "node:dns", "node:dgram", "fetch(", "XMLHttpRequest", "WebSocket", "undici"]) {
    assert.equal(source.includes(banned), false, `the recorder mentions ${banned}`);
  }
});

check("every grader runs with the network blocked and makes no attempt", () => {
  const repo = repoWithCommit("feat: one");
  const dir = scratch("net");
  const analytics = scratch("analytics");
  const argsList = [
    ["record", "--skill", "commit", "--repo", repo],
    ["record", "--skill", "review-pr", "--verdict", write(dir, "v.md", GOOD_VERDICT), "--diff", write(dir, "d.diff", DIFF)],
    ["record", "--skill", "create-pr", "--pr-json", write(dir, "pr.json", JSON.stringify({ title: "feat: x", state: "OPEN" }))],
    ["record", "--skill", "write-prd", "--prd", write(dir, "PRD-x.md", prd(HEADINGS))],
    ["setting", "get"],
    ["setting", "set", "seats", "--yes"],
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

console.log(`\n${failed === 0 ? "all" : "not all"} outcome-recorder checks passed (${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
