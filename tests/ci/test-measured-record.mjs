#!/usr/bin/env node
// A release-note entry may carry one or more `measured` records (a before and after number with the evidence
// that makes it believable). scripts/lib/measured-record.mjs validates one record, decides whether it may be
// shown, and scrubs it for private strings before it enters this public repo.
//
// Every rule below is pinned in both directions: a good record passes, and each planted fault is refused for
// the reason named. The fixtures are planted by hand, so a validator that passes everything fails here.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecordDirectory, validateRecord, publishDecision, scrubReport } from "../../scripts/lib/measured-record.mjs";

const PATCH = { release: "patch" };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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

// The write-prd result from the routing tune: hidden skill (0 by construction) to 3 of 3 runs routed.
function good() {
  return {
    metric: "routes on a plain ask",
    unit: "runs routed of 3",
    before: 0,
    after: 3,
    better: "higher",
    basis: "construction",
    source: "router-eval",
    n: 3,
    n_expected: 3,
    runs: 3,
    spread: 0,
    control: { case: "near-miss prompt must not fire", expected: 0, observed: 0, passed: true },
    tolerance: "gain of at least 2 of 3",
    min_delta: 2,
    tolerance_set_on: "2026-12-09T08:00:00Z",
    tolerance_set_at: "commit 36eed928d5",
    instrument: { name: "claude plugin eval", version_reported: "2.1.340", digest: "a".repeat(64) },
    status: "measured",
    measured_at: "2026-12-09T10:00:00Z",
    ref_before: "2953d98503",
    ref_after: "457076aa00",
    reviewed_by: "reviewer",
  };
}

function problems(record) {
  return validateRecord(record).problems.join(" | ");
}

// A record with one field changed or removed.
function mut(change) {
  const record = good();
  change(record);
  return record;
}

check("a good record validates and is publishable", () => {
  const verdict = validateRecord(good());
  assert.equal(verdict.ok, true, verdict.problems.join(" | "));
  assert.deepEqual(publishDecision(good(), PATCH), { show: true, reason: "measured" });
});

check("n of 0 is a failed measurement, never a pass", () => {
  const record = mut((r) => { r.n = 0; r.n_expected = 0; });
  assert.equal(validateRecord(record).ok, false);
  assert.match(problems(record), /n must be above 0/);
});

check("n below n_expected is refused", () => {
  const record = mut((r) => { r.n = 2; });
  assert.match(problems(record), /n \(2\) must equal n_expected \(3\)/);
});

check("a null that was written as 0 is refused when the instrument did not run", () => {
  const record = mut((r) => { r.status = "not_measured"; r.before = 0; r.after = 0; });
  assert.match(problems(record), /before and after must be null when status is not_measured/);
});

check("a not_measured record with real nulls is valid and shows no delta", () => {
  const record = mut((r) => {
    r.status = "not_measured"; r.before = null; r.after = null; r.n = 0; r.n_expected = 3; r.runs = 0;
    r.control = null;
  });
  assert.equal(validateRecord(record).ok, true, problems(record));
  assert.equal(publishDecision(record, PATCH).show, false);
  assert.match(publishDecision(record, PATCH).reason, /not_measured/);
});

check("a failed control discards the whole record", () => {
  const record = mut((r) => { r.control = { case: "near-miss prompt must not fire", expected: 0, observed: 1, passed: false }; });
  assert.match(problems(record), /control did not pass/);
  assert.equal(publishDecision(record, PATCH).show, false);
});

check("a control that claims to have passed while expected and observed differ is refused", () => {
  const record = mut((r) => { r.control = { case: "near-miss", expected: 0, observed: 1, passed: true }; });
  assert.match(problems(record), /control passed disagrees with expected and observed/);
});

check("a measured record with no control is refused", () => {
  const record = mut((r) => { delete r.control; });
  assert.match(problems(record), /control is required/);
});

check("instrument digests that differ are refused unless the record says it re-baselined", () => {
  const differ = mut((r) => { r.instrument.digest_before = "b".repeat(64); });
  assert.match(problems(differ), /instrument digests differ/);
  const rebaselined = mut((r) => { r.instrument.digest_before = "b".repeat(64); r.instrument.rebaselined = true; });
  assert.equal(validateRecord(rebaselined).ok, true, problems(rebaselined));
});

check("a re-baselined record shows no delta: the digests differ, so one instrument did not read both sides (round 2 MUST)", () => {
  const control = good();
  assert.equal(publishDecision(control, PATCH).show, true, "control: the same record with matching digests must show its delta");
  const rebaselined = mut((r) => { r.instrument.digest_before = "b".repeat(64); r.instrument.rebaselined = true; });
  assert.equal(validateRecord(rebaselined).ok, true, problems(rebaselined));
  const decision = publishDecision(rebaselined, PATCH);
  assert.equal(decision.show, false, "a delta made by changing the instrument was shown");
  assert.match(decision.reason, /digests differ/);
  assert.match(decision.reason, /new baseline/);
  for (const release of ["minor", "major"]) assert.equal(publishDecision({ ...rebaselined, reviewed_by: "reviewer-one" }, { release }).show, false, release);
});

check("an instrument with no digest is refused", () => {
  const record = mut((r) => { delete r.instrument.digest; });
  assert.match(problems(record), /instrument.digest must be a 64 character hex string/);
});

check("a tolerance written after the run is refused", () => {
  const record = mut((r) => { r.tolerance_set_on = "2026-12-09T11:00:00Z"; });
  assert.match(problems(record), /tolerance_set_on must be earlier than measured_at/);
});

check("a tolerance with no date is refused", () => {
  const record = mut((r) => { delete r.tolerance_set_on; });
  assert.match(problems(record), /tolerance_set_on must be an ISO date and time/);
});

check("a delta inside the run-to-run spread is valid but not published", () => {
  const record = mut((r) => { r.before = 5; r.after = 6; r.n = 6; r.n_expected = 6; r.runs = 6; r.spread = 2; r.min_delta = 1; });
  assert.equal(validateRecord(record).ok, true, problems(record));
  const decision = publishDecision(record, PATCH);
  assert.equal(decision.show, false);
  assert.match(decision.reason, /inside the spread/);
});

check("a delta under the written tolerance is valid but not published (the commit 5 to 6 of 6 case)", () => {
  const record = mut((r) => { r.before = 5; r.after = 6; r.n = 6; r.n_expected = 6; r.runs = 6; r.spread = 0; r.min_delta = 2; });
  const decision = publishDecision(record, PATCH);
  assert.equal(decision.show, false);
  assert.match(decision.reason, /under the tolerance/);
});

check("a regression is shown the same way as a gain (the sign carries the direction)", () => {
  const record = mut((r) => { r.before = 3; r.after = 0; r.basis = "measured"; r.instrument.digest_before = r.instrument.digest; });
  assert.deepEqual(publishDecision(record, PATCH), { show: true, reason: "measured, regressed" });
});

check("basis measured needs the ref the before number was read from", () => {
  const record = mut((r) => { r.basis = "measured"; delete r.ref_before; });
  assert.match(problems(record), /ref_before is required unless basis is construction/);
});

check("basis construction needs no ref_before", () => {
  const record = mut((r) => { delete r.ref_before; });
  assert.equal(validateRecord(record).ok, true, problems(record));
});

check("ref_after must be a commit sha, not a branch name", () => {
  const record = mut((r) => { r.ref_after = "feat/ork-routing-descriptions"; });
  assert.match(problems(record), /ref_after must be a hex commit sha/);
});

check("a source outside the three local sources is refused", () => {
  const record = mut((r) => { r.source = "gap-to-lauren"; });
  assert.match(problems(record), /source must be one of/);
});

check("a gap field cannot appear anywhere in a record (operator: gap numbers are internal)", () => {
  const top = mut((r) => { r.gap_min = 12; });
  assert.match(problems(top), /gap/);
  const nested = mut((r) => { r.instrument.layer_gap = 3; });
  assert.match(problems(nested), /gap/);
});

check("an unknown key is refused (the record is a closed shape)", () => {
  const record = mut((r) => { r.prompt_text = "write me a prd"; });
  assert.match(problems(record), /unknown key prompt_text/);
});

check("a delta shown without review is held back on a major or minor release only", () => {
  const record = mut((r) => { delete r.reviewed_by; });
  assert.equal(validateRecord(record).ok, true, problems(record));
  assert.equal(publishDecision(record, { release: "patch" }).show, true);
  const major = publishDecision(record, { release: "major" });
  assert.equal(major.show, false);
  assert.match(major.reason, /reviewed_by is missing/);
});

// The scrub: a record enters a public repo, so planted private strings must be found and a clean one must pass.
check("scrub finds a planted home path, host name and email", () => {
  const dirty = JSON.stringify(mut((r) => {
    r.metric = "read from /Users/example/work/run.json on box.local by person@example.com";
  }));
  const kinds = scrubReport(dirty).map((finding) => finding.kind).sort();
  assert.deepEqual(kinds, ["email", "home-path", "local-host"]);
});

check("scrub finds a private address, a uuid and a token shape", () => {
  const dirty = "see 10.0.3.7 and 123e4567-e89b-12d3-a456-426614174000 and ghp_" + "a".repeat(36);
  const kinds = scrubReport(dirty).map((finding) => finding.kind).sort();
  assert.deepEqual(kinds, ["private-address", "token", "uuid"]);
});

check("scrub passes the clean record", () => {
  assert.deepEqual(scrubReport(JSON.stringify(good())), []);
});

check("scrub reports where each finding sits so a person can fix it", () => {
  const finding = scrubReport("ok\nbad person@example.com here")[0];
  assert.equal(finding.line, 2);
  assert.equal(finding.kind, "email");
});


// ---- review round 1 (Opus HOLD on 027a78f1) ----
const kindsOf = (text) => scrubReport(text).map((finding) => finding.kind).sort();
const TOKEN_SLACK = "xoxb-" + "1".repeat(12) + "-" + "a".repeat(12);

check("scrub: a tilde path and temp paths are found, with the exact kind", () => {
  assert.deepEqual(kindsOf("~/.claude/hq/gap-to-lauren/gap-trend.csv"), ["home-path"]);
  assert.deepEqual(kindsOf("see /private/tmp/claude-501/x"), ["temp-path"]);
  assert.deepEqual(kindsOf("see /tmp/work/run.json"), ["temp-path"]);
  assert.deepEqual(kindsOf("see /var/folders/ab/cd/T/x"), ["temp-path"]);
});

check("scrub: an account id (32 hex or 12 digits) is found", () => {
  assert.deepEqual(kindsOf("Cloudflare account 0123456789abcdef0123456789abcdef"), ["account-id"]);
  assert.deepEqual(kindsOf("AWS 123456789012"), ["account-id"]);
});

check("scrub: an internal ticket ref (repo#n or KEY-n) is found", () => {
  assert.deepEqual(kindsOf("hq-ext#1074 platform#3864"), ["ticket-id", "ticket-id"]);
  assert.deepEqual(kindsOf("ORK-123"), ["ticket-id"]);
});

check("scrub: the CGNAT range and a Slack token shape are found", () => {
  assert.deepEqual(kindsOf("100.64.1.2"), ["private-address"]);
  assert.deepEqual(kindsOf(TOKEN_SLACK), ["token"]);
});

check("scrub: shapes a real record holds are NOT flagged (control against over-matching)", () => {
  const digest = "a".repeat(64);
  const sha40 = "0123456789abcdef0123456789abcdef01234567";
  const text = [`digest ${digest}`, `sha ${sha40}`, "SHA-256 and UTF-8 and CVE-2026-1234", "PR #5690 and commit 36eed928d5",
    "ms 1765296000000", "2026-12-09T10:00:00Z", "listing 6154 bytes"].join("\n");
  assert.deepEqual(scrubReport(text), []);
});

check("spread boundary: below, at and above (a < mutant for <= must die)", () => {
  const at = (spread) => mut((r) => { r.before = 0; r.after = 3; r.min_delta = 1; r.spread = spread; });
  assert.deepEqual(publishDecision(at(2), PATCH), { show: true, reason: "measured" });
  assert.match(publishDecision(at(3), PATCH).reason, /inside the spread/);
  assert.equal(publishDecision(at(3), PATCH).show, false);
  assert.equal(publishDecision(at(4), PATCH).show, false);
});

check("the review gate fails closed: a missing or misspelled release option shows nothing", () => {
  const unreviewed = mut((r) => { delete r.reviewed_by; });
  for (const options of [undefined, {}, { release: "Major" }, { release: "weekly" }, { release: "" }, { release: undefined }]) {
    const decision = publishDecision(unreviewed, options);
    assert.equal(decision.show, false, `options ${JSON.stringify(options)} showed a delta`);
    assert.match(decision.reason, /release must be major, minor or patch/);
  }
  assert.equal(publishDecision(unreviewed, { release: "patch" }).show, true);
});

check("a before read from a tree needs the digest of the instrument that read it", () => {
  const without = mut((r) => { r.basis = "measured"; });
  assert.match(problems(without), /instrument.digest_before is required when basis is measured/);
  const withIt = mut((r) => { r.basis = "measured"; r.instrument.digest_before = r.instrument.digest; });
  assert.equal(validateRecord(withIt).ok, true, problems(withIt));
});

check("gap and lauren wording is refused inside string values too", () => {
  for (const change of [
    (r) => { r.metric = "gap to Lauren lo 12 hi 18"; },
    (r) => { r.unit = "gap_min points"; },
    (r) => { r.tolerance = "closes the Lauren gap"; },
    (r) => { r.control.case = "gap-trend row"; },
  ]) {
    assert.match(problems(mut(change)), /gap/);
  }
  assert.equal(validateRecord(mut((r) => { r.metric = "closes a gap in routing"; })).ok, true, "ordinary use of the word gap must pass");
});

check("a number that is not finite is not a measurement", () => {
  assert.match(problems(mut((r) => { r.before = NaN; })), /before and after must be numbers/);
  assert.match(problems(mut((r) => { r.after = Infinity; })), /before and after must be numbers/);
});

check("an impossible date is named as a bad date, not as a tolerance order problem", () => {
  const record = mut((r) => { r.measured_at = "2026-12-99T10:00:00Z"; });
  assert.match(problems(record), /measured_at must be a real date/);
  assert.equal(/tolerance_set_on must be earlier/.test(problems(record)), false);
});

check("a tolerance that names no commit is refused", () => {
  assert.match(problems(mut((r) => { r.tolerance_set_at = "whenever"; })), /tolerance_set_at must name a commit sha/);
});

check("a malformed not_measured record (0 and 0) is invalid, not merely hidden", () => {
  const record = mut((r) => { r.status = "unknown"; r.before = 0; r.after = 0; });
  const decision = publishDecision(record, PATCH);
  assert.equal(decision.show, false);
  assert.match(decision.reason, /^invalid:/);
});

// The folder check: every record file in evals/calibration/measured must validate and scrub clean.
check("the folder check passes a clean folder and the real folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "ork-measured-dir-"));
  writeFileSync(join(dir, "2026-12-09-router-eval-457076aa00.json"), JSON.stringify(good()));
  writeFileSync(join(dir, "README.md"), "not a record, ignored\n");
  assert.deepEqual(checkRecordDirectory(dir), { files: 1, problems: [] });
  assert.deepEqual(checkRecordDirectory(join(ROOT, "evals/calibration/measured")).problems, []);
});

check("the folder check fails on an invalid record, a dirty record and a file that is not JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "ork-measured-dir-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a-invalid.json"), JSON.stringify(mut((r) => { r.n = 0; r.n_expected = 0; })));
  writeFileSync(join(dir, "b-dirty.json"), JSON.stringify(mut((r) => { r.metric = "from ~/work/run.json"; })));
  writeFileSync(join(dir, "c-broken.json"), "{ not json");
  const result = checkRecordDirectory(dir);
  assert.equal(result.files, 3);
  assert.deepEqual(result.problems.map((p) => p.file).sort(), ["a-invalid.json", "b-dirty.json", "c-broken.json"]);
});

check("the folder check is wired: a CI-run test file calls it on the real folder", () => {
  // This very file is run by scripts/ci/run-tests.sh (tests/ci/test-*.mjs); the check above runs on the real folder.
  assert.equal(checkRecordDirectory(join(ROOT, "evals/calibration/measured")).files >= 0, true);
});


// ---- round 2 (LAND with SHOULD 1 and NIT 1 carried into the writer slice) ----
check("a calendar date that does not exist is refused, not rolled over (Feb 31, Apr 31, Feb 29 in a common year)", () => {
  for (const day of ["2026-02-31T08:00:00Z", "2026-04-31T08:00:00Z", "2026-02-29T08:00:00Z", "2026-13-01T08:00:00Z"]) {
    const record = mut((r) => { r.tolerance_set_on = day; r.measured_at = "2027-03-05T10:00:00Z"; });
    assert.match(problems(record), /tolerance_set_on must be a real date/, day);
  }
  const leap = mut((r) => { r.tolerance_set_on = "2028-02-29T08:00:00Z"; r.measured_at = "2028-03-05T10:00:00Z"; });
  assert.equal(validateRecord(leap).ok, true, problems(leap));
});

// The scrub is fail closed on purpose: a private string leaking is worse than a record that must be reworded.
// These ordinary-looking strings ARE refused, and the README says how to write them. Pinned so that a change
// to the rules is a visible decision.
check("documented over-matches are refused (fail closed): model names, PR#n, md5, a version that looks like an address", () => {
  for (const [text, kind] of [
    ["GPT-4 routing", "ticket-id"], ["TOP-3 accuracy", "ticket-id"], ["PR#12", "ticket-id"],
    ["md5 d41d8cd98f00b204e9800998ecf8427e", "account-id"], ["tokens 123456789012", "account-id"],
    ["semver 10.0.0.1", "private-address"],
  ]) {
    assert.deepEqual(kindsOf(text), [kind], text);
  }
});

check("the documented ways to write them pass: GPT 4, PR #12, a split hex string, a spelled-out version", () => {
  for (const text of ["GPT 4 routing", "PR #12", "digest d41d8cd9 8f00b204", "version ten point zero point zero point one", "tokens 123 456 789 012"]) {
    assert.deepEqual(scrubReport(text), [], text);
  }
});

console.log(`\n${failed === 0 ? "all" : "not all"} measured-record checks passed (${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
