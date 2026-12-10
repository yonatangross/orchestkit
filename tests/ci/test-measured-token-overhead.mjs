#!/usr/bin/env node
// scripts/measured/write-token-overhead.mjs turns two git refs into one `measured` record for the skill listing
// size (the always-loaded name + description + when_to_use of every model-facing skill, in UTF-8 bytes).
//
// The input is immutable: each ref is exported with `git archive`, so a file another process is editing, or an
// uncommitted change, can never leak into a number. The control is the planted must-fail case the token gate
// already uses: a description over the cap must be counted as over. A measurer that cannot see it is refused.
//
// The fixtures are small hand-built repos. Totals are written out by hand (name + description bytes), not
// computed by the code under test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishDecision, scrubReport, validateRecord } from "../../scripts/lib/measured-record.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../..");
const WRITER = join(ROOT, "scripts/measured/write-token-overhead.mjs");
const REAL_MEASURER = join(ROOT, "tests/performance/skill-listing-measure.py");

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

const work = mkdtempSync(join(tmpdir(), "ork-measured-"));
let counter = 0;

function git(dir, ...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir, encoding: "utf8",
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function skill(name, description, extra = "") {
  return `---\nname: ${name}\ndescription: "${description}"\n${extra}---\n\n# ${name}\n`;
}

function put(dir, path, text) {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

// before: alpha (5 + 100) + beta (4 + 50) = 159 bytes; gamma is hidden so it is not listed.
// after:  alpha (5 + 40)  + beta (4 + 50) = 99 bytes.
function fixture({ measurer = "real" } = {}) {
  counter += 1;
  const dir = join(work, `repo-${counter}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  const place = () => {
    if (measurer === "real") {
      mkdirSync(join(dir, "tests/performance"), { recursive: true });
      copyFileSync(REAL_MEASURER, join(dir, "tests/performance/skill-listing-measure.py"));
    } else {
      put(dir, "tests/performance/skill-listing-measure.py", measurer);
    }
  };
  place();
  put(dir, "src/skills/alpha/SKILL.md", skill("alpha", "a".repeat(100)));
  put(dir, "src/skills/beta/SKILL.md", skill("beta", "b".repeat(50)));
  put(dir, "src/skills/gamma/SKILL.md", skill("gamma", "g".repeat(500), "disable-model-invocation: true\n"));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "before");
  const before = git(dir, "rev-parse", "HEAD");
  put(dir, "src/skills/alpha/SKILL.md", skill("alpha", "a".repeat(40)));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "after");
  const after = git(dir, "rev-parse", "HEAD");
  return { dir, before, after };
}

function run(dir, extra = [], { out = join(work, `out-${(counter += 1)}`), tmp = join(work, `tmp-${(counter += 1)}`) } = {}) {
  mkdirSync(tmp, { recursive: true });
  const args = [
    WRITER, "--repo", dir, "--before-ref", "HEAD~1", "--after-ref", "HEAD", "--out-dir", out,
    "--tolerance", "listing shrinks by at least 20 bytes", "--min-delta", "20",
    "--tolerance-set-on", `${new Date().toISOString().slice(0, 10)}T00:00:00Z`, "--tolerance-set-at", `commit ${git(dir, "rev-parse", "HEAD~1")}`,
    ...extra,
  ];
  const result = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, TMPDIR: tmp } });
  const leftovers = existsSync(tmp) ? readdirSync(tmp) : [];
  const files = existsSync(out) ? readdirSync(out) : [];
  const record = files.length === 1 ? JSON.parse(readFileSync(join(out, files[0]), "utf8")) : null;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, out, files, record, leftovers };
}

check("two refs become one valid record with the hand-computed totals", () => {
  const { dir } = fixture();
  const { status, record, stderr } = run(dir);
  assert.equal(status, 0, stderr);
  assert.equal(record.before, 159);
  assert.equal(record.after, 99);
  assert.equal(record.better, "lower");
  assert.equal(record.unit, "bytes");
  assert.equal(record.source, "token-overhead");
  assert.equal(record.basis, "measured");
  assert.equal(record.status, "measured");
  assert.equal(validateRecord(record).ok, true, validateRecord(record).problems.join(" | "));
});

check("a listing that shrank past the written tolerance is publishable", () => {
  const { dir } = fixture();
  assert.deepEqual(publishDecision(run(dir).record, { release: "patch" }), { show: true, reason: "measured" });
});

check("a change under the written tolerance is recorded but not published", () => {
  const { dir } = fixture();
  const { record } = run(dir, ["--min-delta", "100"]);
  assert.equal(record.before, 159);
  assert.equal(publishDecision(record, { release: "patch" }).show, false);
  assert.match(publishDecision(record, { release: "patch" }).reason, /under the tolerance/);
});

check("digest_before is always written, so a measured record can be checked against its two instruments", () => {
  const { dir } = fixture();
  const { instrument } = run(dir).record;
  assert.match(instrument.digest_before, /^[0-9a-f]{64}$/);
  assert.equal(instrument.digest_before, instrument.digest, "the measurer did not change between the refs");
});

check("a hidden skill (disable-model-invocation) is not counted", () => {
  const { dir } = fixture();
  assert.equal(run(dir).record.before, 159, "gamma is 500 bytes and must not be in the total");
});

check("the refs are stored as commit shas, never names", () => {
  const { dir, before, after } = fixture();
  const { record } = run(dir);
  assert.equal(record.ref_before, before.slice(0, 10));
  assert.equal(record.ref_after, after.slice(0, 10));
});

check("the number comes from the commit, not from the working tree", () => {
  const { dir } = fixture();
  put(dir, "src/skills/alpha/SKILL.md", skill("alpha", "a".repeat(250)));
  put(dir, "src/skills/delta/SKILL.md", skill("delta", "d".repeat(200)));
  assert.equal(run(dir).record.after, 99, "an uncommitted edit leaked into the measurement");
});

check("the control passes and is recorded: a planted over-cap description is counted as over", () => {
  const { dir } = fixture();
  const { record } = run(dir);
  assert.deepEqual(record.control, { case: "a 300 byte description must be counted as over the 260 byte cap, by the measurer at each ref", expected: [1, 1], observed: [1, 1], passed: true });
});

check("a measurer that cannot see the planted fault is refused and nothing is written", () => {
  const blind = "import sys\nprint('TOTAL 159 0')\n";
  const { dir } = fixture({ measurer: blind });
  const { status, files, stderr } = run(dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /control failed/);
  assert.deepEqual(files, []);
});

check("a BEFORE measurer that cannot see the planted fault is refused even with --rebaselined (Opus MUST)", () => {
  const blind = "import sys\nprint('TOTAL ' + str(159 * 10) + ' 0')\n";
  const { dir } = fixture({ measurer: blind });
  // put the real measurer at HEAD: before (HEAD~1) is blind, after (HEAD) is good, and the digests differ
  put(dir, "tests/performance/skill-listing-measure.py", readFileSync(REAL_MEASURER, "utf8"));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "good measurer");
  const refused = run(dir, ["--before-ref", "HEAD~1", "--after-ref", "HEAD", "--rebaselined", "--tolerance-set-at", `commit ${git(dir, "rev-parse", "HEAD~2")}`]);
  assert.notEqual(refused.status, 0, "a broken before measurer produced a record");
  assert.match(refused.stderr, /control failed.*before/i);
  assert.deepEqual(refused.files, []);
  const converse = run(dir, ["--before-ref", "HEAD", "--after-ref", "HEAD~1", "--rebaselined", "--tolerance-set-at", `commit ${git(dir, "rev-parse", "HEAD~2")}`]);
  assert.notEqual(converse.status, 0);
  assert.match(converse.stderr, /control failed.*after/i);
});

check("a measurer that changed between the two refs is refused unless the run says it re-baselined", () => {
  const { dir } = fixture();
  put(dir, "tests/performance/skill-listing-measure.py", readFileSync(REAL_MEASURER, "utf8") + "\n# changed\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "measurer change");
  const refused = run(dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /instrument digests differ/);
  assert.deepEqual(refused.files, []);
  const allowed = run(dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD", "--rebaselined"]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.record.instrument.rebaselined, true);
});

check("a rebaselined run whose before measurer reads a different total passes the control but shows no delta (round 2 MUST, the reviewer's input)", () => {
  // The before measurer counts the over-cap case correctly (so the planted control passes) but adds 5000 to the
  // total. Without the publish rule this would publish a 5000 byte drop made entirely by the instrument change.
  const inflated = readFileSync(REAL_MEASURER, "utf8").replace('print("TOTAL %d %d" % (total, over))', 'print("TOTAL %d %d" % (total + 5000, over))');
  assert.notEqual(inflated, readFileSync(REAL_MEASURER, "utf8"), "the planted measurer was not planted");
  const { dir } = fixture({ measurer: inflated });
  put(dir, "tests/performance/skill-listing-measure.py", readFileSync(REAL_MEASURER, "utf8"));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "real measurer");
  const refused = run(dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD"]);
  assert.notEqual(refused.status, 0, "the default path must still refuse a measurer change");
  const written = run(dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD", "--rebaselined"]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.record.before, 159 + 5000, "the planted measurer did not inflate the before total");
  assert.deepEqual(written.record.control.observed, [1, 1], "the planted control must pass on both measurers");
  const decision = publishDecision(written.record, { release: "patch" });
  assert.equal(decision.show, false, "a 5000 byte drop made by the instrument change was shown");
  assert.match(decision.reason, /digests differ/);
  // control: the same two trees read by ONE measurer (no change) still show the real 60 byte drop
  const plain = fixture();
  const shown = run(plain.dir);
  assert.equal(publishDecision(shown.record, { release: "patch" }).show, true, "control: an honest delta must still show");
});

check("--tolerance-set-at must not name a commit dated after tolerance_set_on (round 2 NIT 1)", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--tolerance-set-on", "2026-11-01T00:00:00Z"]);
  assert.notEqual(refused.status, 0, "a record said the tolerance was set before the commit that set it existed");
  assert.match(refused.stderr, /tolerance-set-at.*after.*tolerance-set-on/i);
  assert.deepEqual(refused.files, []);
  assert.equal(run(dir).status, 0, "control: the same run with a consistent date must still write");
});

check("an unknown ref is refused and writes nothing (no zero is invented)", () => {
  const { dir } = fixture();
  const { status, files } = run(dir, ["--after-ref", "no-such-ref"]);
  assert.notEqual(status, 0);
  assert.deepEqual(files, []);
});

check("--tolerance-set-at must resolve to a real commit that is older than the run", () => {
  const { dir } = fixture();
  const unknown = run(dir, ["--tolerance-set-at", "commit deadbeefde"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /tolerance-set-at.*does not resolve/i);
  assert.deepEqual(unknown.files, []);
  // a commit dated in the future is not older than the run
  writeFileSync(join(dir, "future.txt"), "x\n");
  const env = { ...process.env, GIT_COMMITTER_DATE: "2090-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2090-01-01T00:00:00Z" };
  assert.equal(spawnSync("git", ["add", "."], { cwd: dir }).status, 0);
  assert.equal(spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "future"], { cwd: dir, env }).status, 0);
  const future = run(dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD~1", "--tolerance-set-at", `commit ${git(dir, "rev-parse", "HEAD")}`]);
  assert.notEqual(future.status, 0);
  assert.match(future.stderr, /not older than the run/i);
  assert.deepEqual(future.files, []);
  assert.equal(run(dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD~1"]).status, 0);
});

check("a refusal leaves no scratch directory behind", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--after-ref", "HEAD~1", "--before-ref", "no-such-ref"]);
  assert.notEqual(refused.status, 0);
  assert.deepEqual(refused.leftovers, [], "a scratch dir was left in TMPDIR");
  const blind = fixture({ measurer: "import sys\nprint('TOTAL 159 0')\n" });
  const second = run(blind.dir);
  assert.notEqual(second.status, 0);
  assert.deepEqual(second.leftovers, [], "a scratch dir was left after a failed control");
  // the failing export of the second ref happens after the first ref was already exported
  const { dir: third } = fixture();
  writeFileSync(join(third, "marker.txt"), "x\n");
  git(third, "rm", "-q", "-r", "src/skills");
  git(third, "commit", "-q", "-m", "drop skills");
  const exportFail = run(third, ["--before-ref", "HEAD~2", "--after-ref", "HEAD"]);
  assert.notEqual(exportFail.status, 0);
  assert.deepEqual(exportFail.leftovers, [], "a scratch dir was left after a failing export");
});

check("a reviewer must look like a handle, not a machine or seat name with spaces", () => {
  const { dir } = fixture();
  assert.notEqual(run(dir, ["--reviewed-by", "y2g conductor 7"]).status, 0);
  assert.equal(run(dir, ["--reviewed-by", "yonatan"]).status, 0);
});

check("a tolerance written after the run is refused and writes nothing", () => {
  const { dir } = fixture();
  const { status, files, stderr } = run(dir, ["--tolerance-set-on", "2090-01-01T00:00:00Z"]);
  assert.notEqual(status, 0);
  assert.match(stderr, /tolerance_set_on must be earlier than measured_at/);
  assert.deepEqual(files, []);
});

check("the file name carries the date, the source and both shas, so two before refs for one after sha do not collide", () => {
  const { dir, after } = fixture();
  const { files } = run(dir);
  const before = git(dir, "rev-parse", "HEAD~1");
  assert.match(files[0], new RegExp(`^\\d{4}-\\d{2}-\\d{2}-token-overhead-${before.slice(0, 10)}-${after.slice(0, 10)}\\.json$`));
});

check("an existing record is never overwritten", () => {
  const { dir } = fixture();
  const first = run(dir);
  const second = run(dir, [], { out: first.out });
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /already exists/);
});

check("the written file passes the scrub: no path, host or e-mail from the run", () => {
  const { dir } = fixture();
  const { out, files } = run(dir);
  const text = readFileSync(join(out, files[0]), "utf8");
  assert.deepEqual(scrubReport(text), []);
  assert.equal(text.includes(dir), false, "the repository path reached the record");
  assert.equal(text.includes(tmpdir()), false, "a temp path reached the record");
});

check("a gap field cannot be added from the command line", () => {
  const { dir } = fixture();
  const { status, files } = run(dir, ["--gap-min", "12"]);
  assert.notEqual(status, 0);
  assert.deepEqual(files, []);
});

console.log(`\n${failed === 0 ? "all" : "not all"} token-overhead writer checks passed (${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
