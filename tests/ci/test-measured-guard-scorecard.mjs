#!/usr/bin/env node
// scripts/measured/write-guard-scorecard.mjs turns the guard scorecard (docs/site/public/scorecard/scorecard.json)
// at two NAMED commits into one `measured` record: how many of a guard's fixed attacks it blocked (higher is
// better) or how many ordinary commands it blocked by mistake (lower is better).
//
// The input is immutable: the file is read with `git show <sha>:<path>`, so a working tree another process is
// editing can never leak into a number. Nothing is written unless the scorecard says valid true at BOTH
// commits, every control it names is ok, the mutants were measured, and the counts agree with themselves.
//
// The fixtures are small hand-built repos. Counts are written out by hand, not computed by the code under test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishDecision, validateRecord } from "../../scripts/lib/measured-record.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../..");
const WRITER = join(ROOT, "scripts/measured/write-guard-scorecard.mjs");
const CARD = "docs/site/public/scorecard/scorecard.json";
const SCRIPTS = ["scripts/ci/guard-scorecard.mjs", "scripts/ci/guard-scorecard-cases.mjs", "scripts/ci/guard-scorecard-mutants.mjs"];
// The case files and the runner the scorecard reads (review M2): they are part of the instrument.
const CASE_FILES = [
  "src/hooks/src/__tests__/fixtures/egress-deny-commands.ts",
  "src/hooks/src/__tests__/fixtures/review-gate-raw-writes.ts",
  "src/hooks/src/__tests__/fixtures/negative-corpus.ts",
  "tests/hooks/run-hook-with-dist.mjs",
];
// The guard code the numbers are about: a change here after the scorecard ran makes the file stale (review M1).
const GUARD_CODE = "src/hooks/src/entries/pretool.ts";
const HOOKS_JSON = "src/hooks/hooks.json";
// The runner every case goes through and the build that makes the bundle it runs against (review round 2, M3).
const RUNNER_AND_BUILD = [
  "src/hooks/bin/run-hook.mjs",
  "src/hooks/bin/output-guard.mjs",
  "src/hooks/esbuild.config.mjs",
  "src/hooks/package.json",
  "src/hooks/bun.lock",
  "src/hooks/tsconfig.json",
];
// The two suites behind the required mutant control (round 2, S3). They are unit test files, so the exclusion of
// *.test.ts must not hide them.
const MUTANT_SUITES = [
  "src/hooks/src/__tests__/integration/runner-egress-guard-deny.test.ts",
  "src/hooks/src/__tests__/integration/runner-review-post-gate.test.ts",
];
// The controls scripts/ci/guard-scorecard.mjs names; the writer requires the two that can fail by name (review S1).
const CONTROL_ORDINARY = "ordinary command passes through every guard (ls -la)";
const CONTROL_MUTANT = "control mutants (deny loop skipped, every deny becomes allow) are killed";
const REAL_CONTROLS = [
  { name: CONTROL_ORDINARY, ok: true },
  { name: "every guard has deny and allow cases", ok: true },
  { name: "no case errored", ok: true },
  { name: CONTROL_MUTANT, ok: true },
  { name: "no mutant errored", ok: true },
];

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

const work = mkdtempSync(join(tmpdir(), "ork-measured-card-"));
let counter = 0;

function git(dir, ...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir, encoding: "utf8",
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function put(dir, path, text) {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

// A scorecard in the shape scripts/ci/guard-scorecard.mjs writes. Controls are named, each with ok.
function card({ egress = { n: 10, hit: 8 }, allow = { n: 20, falsePositives: 3 }, valid = true, mutantsMeasured = true, controls, schema = 1, guards, label = "egress guard", errors = 0, sha = "e1bc505", dirty = false } = {}) {
  return {
    schema,
    version: "10.25.5",
    sha,
    dirty,
    generated: "2026-12-09T12:19:55.511Z",
    valid,
    controls: controls ?? REAL_CONTROLS.map((control) => ({ ...control })),
    mutantsMeasured,
    guards: guards ?? {
      egress: {
        label,
        deny: { n: egress.n, hit: egress.hit, low: 0, high: 100 },
        allow: { n: allow.n, falsePositives: allow.falsePositives, low: 0, high: 100 },
        errors,
        excludedCases: [],
        misses: Array.from({ length: egress.n - egress.hit }, (_, index) => `miss ${index + 1}`),
        falsePositives: Array.from({ length: allow.falsePositives }, (_, index) => `fp ${index + 1}`),
      },
    },
  };
}

// History, like the real one: the scorecard is run at a commit and the file is committed on top of it, so the card's
// sha is the PARENT of the commit that holds the card.
//   c0 base (all inputs v1)
//   c1 BEFORE ref: the scorecard run at c0 is committed          (8 of 10 attacks blocked, 3 of 20 by mistake)
//   c2 the guard (or something else the scorecard reads) changes
//   c3 AFTER ref: the scorecard run at c2 is committed           (10 of 10 attacks blocked, 1 of 20 by mistake)
// Options plant one fault each: a stale or missing card sha, a changed case file, extra files in c3.
function fixture({
  before = card(), after = card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 } }), instrumentAfter = "v1",
  guardAfter = "v2", touch = null, afterSha = "c2", beforeSha = "c0", staleBefore = false, afterFiles = {}, noSha = false, noDirty = false,
} = {}) {
  counter += 1;
  const dir = join(work, `repo-${counter}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const path of [...SCRIPTS, ...CASE_FILES, GUARD_CODE, ...RUNNER_AND_BUILD, ...MUTANT_SUITES]) put(dir, path, `// ${path} v1\n`);
  put(dir, HOOKS_JSON, "{}\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "c0");
  const c0 = git(dir, "rev-parse", "--short=7", "HEAD");
  const withSha = (value, sha) => {
    const base = noSha ? (({ sha: _drop, ...rest }) => rest)(value) : { ...value, sha };
    return noDirty ? (({ dirty: _gone, ...rest }) => rest)(base) : base;
  };
  if (staleBefore) put(dir, GUARD_CODE, `// ${GUARD_CODE} changed after the before card ran\n`);
  put(dir, CARD, `${JSON.stringify(withSha(before, beforeSha === "c0" ? c0 : beforeSha), null, 2)}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "c1");
  if (guardAfter !== "v1") put(dir, GUARD_CODE, `// ${GUARD_CODE} ${guardAfter}\n`);
  if (instrumentAfter !== "v1") put(dir, SCRIPTS[1], `// ${SCRIPTS[1]} ${instrumentAfter}\n`);
  if (touch) put(dir, touch, `// ${touch} edited between the two refs\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c2");
  const c2 = git(dir, "rev-parse", "--short=7", "HEAD");
  put(dir, CARD, `${JSON.stringify(withSha(after, afterSha === "c2" ? c2 : afterSha === "c0" ? c0 : afterSha), null, 2)}\n`);
  for (const [path, text] of Object.entries(afterFiles)) put(dir, path, text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c3");
  return { dir };
}

function run(dir, extra = [], { out = join(work, `out-${(counter += 1)}`), omit = [] } = {}) {
  const base = {
    repo: dir, "before-ref": "HEAD~2", "after-ref": "HEAD", guard: "egress", "out-dir": out,
    tolerance: "at least 2 more attacks blocked", "min-delta": "2",
    "tolerance-set-on": `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
    "tolerance-set-at": `commit ${git(dir, "rev-parse", "HEAD~2")}`,
  };
  const args = [WRITER];
  for (const [key, value] of Object.entries(base)) if (!omit.includes(key)) args.push(`--${key}`, value);
  args.push(...extra);
  // an override later on the command line wins, so a test passes `--side allow` through extra
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  const files = existsSync(out) ? readdirSync(out) : [];
  const record = files.length === 1 ? JSON.parse(readFileSync(join(out, files[0]), "utf8")) : null;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, out, files, record };
}

const PATCH = { release: "patch" };

check("two commits become one valid deny record with the hand-computed counts", () => {
  const { dir } = fixture();
  const { status, record, stderr } = run(dir);
  assert.equal(status, 0, stderr);
  assert.equal(record.before, 8);
  assert.equal(record.after, 10);
  assert.equal(record.better, "higher");
  assert.equal(record.unit, "blocked of 10");
  assert.equal(record.source, "guard-scorecard");
  assert.equal(record.basis, "measured");
  assert.equal(record.n, 1);
  assert.equal(record.n_expected, 1);
  assert.equal(record.spread, 0);
  // S1: the control is a fixed list of control names against what the scorecard showed ok at each commit
  assert.deepEqual(record.control.expected, [[CONTROL_ORDINARY, CONTROL_MUTANT], [CONTROL_ORDINARY, CONTROL_MUTANT]]);
  assert.deepEqual(record.control.observed, [[CONTROL_ORDINARY, CONTROL_MUTANT], [CONTROL_ORDINARY, CONTROL_MUTANT]]);
  assert.equal(record.control.passed, true);
  assert.equal(validateRecord(record).ok, true, validateRecord(record).problems.join("; "));
  assert.deepEqual(publishDecision(record, PATCH), { show: true, reason: "measured" });
});

check("the allow side counts ordinary commands blocked by mistake, lower is better", () => {
  const { dir } = fixture();
  const { status, record, stderr } = run(dir, ["--side", "allow", "--min-delta", "1"]);
  assert.equal(status, 0, stderr);
  assert.equal(record.before, 3);
  assert.equal(record.after, 1);
  assert.equal(record.better, "lower");
  assert.equal(record.unit, "blocked by mistake of 20");
  assert.deepEqual(publishDecision(record, PATCH), { show: true, reason: "measured" });
});

check("a change under the tolerance is written but not shown (control: the same pair over the tolerance shows)", () => {
  const { dir } = fixture();
  const small = run(dir, ["--min-delta", "5"]);
  assert.equal(small.status, 0, small.stderr);
  assert.equal(publishDecision(small.record, PATCH).show, false);
  assert.equal(publishDecision(run(dir).record, PATCH).show, true, "control: 2 over a tolerance of 2 must show");
});

check("a scorecard that is not valid at either commit is refused and writes nothing", () => {
  for (const [name, options] of [["before", { before: card({ valid: false }) }], ["after", { after: card({ valid: false, egress: { n: 10, hit: 10 } }) }]]) {
    const { dir } = fixture(options);
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `valid false at ${name} produced a record`);
    assert.match(refused.stderr, /valid/);
    assert.deepEqual(refused.files, []);
  }
});

check("a control that is not ok, at either commit, discards the record", () => {
  const bad = REAL_CONTROLS.map((control) => ({ ...control, ok: control.name === "no case errored" ? false : control.ok }));
  for (const options of [{ before: card({ controls: bad }) }, { after: card({ controls: bad, egress: { n: 10, hit: 10 } }) }]) {
    const { dir } = fixture(options);
    const refused = run(dir);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /control/);
    assert.deepEqual(refused.files, []);
  }
});

check("a scorecard with no controls, or with mutants not measured, is refused", () => {
  for (const options of [{ before: card({ controls: [] }) }, { after: card({ mutantsMeasured: false, egress: { n: 10, hit: 10 } }) }]) {
    const { dir } = fixture(options);
    const refused = run(dir);
    assert.notEqual(refused.status, 0);
    assert.deepEqual(refused.files, []);
  }
});

check("a schema other than 1 is refused", () => {
  const { dir } = fixture({ after: card({ schema: 2, egress: { n: 10, hit: 10 } }) });
  const refused = run(dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /schema/);
  assert.deepEqual(refused.files, []);
});

check("a guard that is not in the scorecard is refused", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--guard", "no-such-guard"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /guard/);
  assert.deepEqual(refused.files, []);
});

check("counts that disagree with themselves are refused: hit over n, errors, a miss list that does not match, n of 0", () => {
  const cases = {
    "hit over n": card({ egress: { n: 10, hit: 10 } }),
  };
  cases["hit over n"].guards.egress.deny.hit = 11;
  const errored = card({ egress: { n: 10, hit: 10 }, errors: 2 });
  const mismatch = card({ egress: { n: 10, hit: 8 } });
  mismatch.guards.egress.misses = [];
  const empty = card({ egress: { n: 0, hit: 0 } });
  const noAllow = card({ egress: { n: 10, hit: 10 }, allow: { n: 0, falsePositives: 0 } });
  const fractional = card({ egress: { n: 10, hit: 10 } });
  fractional.guards.egress.deny.hit = 9.5;
  for (const [name, bad] of [["hit over n", cases["hit over n"]], ["errors", errored], ["miss list", mismatch], ["n of 0", empty], ["allow n of 0", noAllow], ["fractional", fractional]]) {
    // n of 0 is planted on both sides, so the case count check cannot be what refuses it
    const { dir } = fixture(name === "n of 0" ? { before: empty, after: empty } : name === "allow n of 0" ? { before: noAllow, after: noAllow } : { after: bad });
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `${name} produced a record`);
    assert.deepEqual(refused.files, [], name);
  }
});

check("a scorecard missing at a commit, or not JSON, is refused: no zero is invented", () => {
  const { dir } = fixture();
  const noFile = run(dir, ["--before-ref", "HEAD~3"]);
  assert.notEqual(noFile.status, 0);
  assert.deepEqual(noFile.files, []);
  const broken = fixture();
  put(broken.dir, CARD, "{ not json");
  git(broken.dir, "add", ".");
  git(broken.dir, "commit", "-q", "-m", "broken");
  const refused = run(broken.dir, ["--before-ref", "HEAD~3", "--after-ref", "HEAD"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /JSON|parse/i);
  assert.deepEqual(refused.files, []);
});

check("an unknown ref is refused and writes nothing", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--after-ref", "no-such-ref"]);
  assert.notEqual(refused.status, 0);
  assert.deepEqual(refused.files, []);
});

check("the number comes from the commit, never from the working tree (an uncommitted edit changes nothing)", () => {
  const { dir } = fixture();
  put(dir, CARD, `${JSON.stringify(card({ egress: { n: 10, hit: 0 } }), null, 2)}\n`);
  const { status, record, stderr } = run(dir);
  assert.equal(status, 0, stderr);
  assert.equal(record.after, 10, "an uncommitted edit leaked into the record");
});

check("a changed scorecard script between the two commits is refused unless the run says it re-baselined, and then shows no delta", () => {
  const { dir } = fixture({ instrumentAfter: "v2" });
  const refused = run(dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /instrument digests differ/);
  assert.deepEqual(refused.files, []);
  const allowed = run(dir, ["--rebaselined"]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.record.instrument.rebaselined, true);
  assert.notEqual(allowed.record.instrument.digest_before, allowed.record.instrument.digest);
  const decision = publishDecision(allowed.record, PATCH);
  assert.equal(decision.show, false, "a delta made by changing the instrument was shown");
  assert.match(decision.reason, /digests differ/);
});

check("a different case count with the same scripts is refused (the file does not match its instrument)", () => {
  const { dir } = fixture({ after: card({ egress: { n: 12, hit: 12 } }) });
  const refused = run(dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /case count/);
  assert.deepEqual(refused.files, []);
});

check("--tolerance-set-at must resolve to a commit that is not dated after --tolerance-set-on", () => {
  const { dir } = fixture();
  const unknown = run(dir, ["--tolerance-set-at", "commit deadbeefde"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /tolerance-set-at.*does not resolve/i);
  const later = run(dir, ["--tolerance-set-on", "2026-11-01T00:00:00Z"]);
  assert.notEqual(later.status, 0);
  assert.match(later.stderr, /tolerance-set-at.*after.*tolerance-set-on/i);
  assert.deepEqual([...unknown.files, ...later.files], []);
});

check("a reviewer must look like a handle", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--reviewed-by", "conductor seven"]);
  assert.notEqual(refused.status, 0);
  assert.deepEqual(refused.files, []);
  assert.equal(run(dir, ["--reviewed-by", "reviewer-one"]).status, 0);
});

check("an unknown option and a missing required option are refused with exit 2", () => {
  const { dir } = fixture();
  const unknown = run(dir, ["--no-such-option", "x"]);
  assert.equal(unknown.status, 2);
  const bogusSide = run(dir, ["--side", "bogus"]);
  assert.equal(bogusSide.status, 2, "a side that is not deny or allow was accepted");
  assert.deepEqual(bogusSide.files, []);
  const missing = run(dir, [], { omit: ["tolerance"] });
  assert.equal(missing.status, 2);
  assert.deepEqual([...unknown.files, ...missing.files], []);
});

check("gap wording or a private string in the scorecard text never reaches a record", () => {
  const gap = fixture({ after: card({ egress: { n: 10, hit: 10 }, label: "egress guard, gap to target 7" }) });
  const refusedGap = run(gap.dir);
  assert.notEqual(refusedGap.status, 0);
  assert.deepEqual(refusedGap.files, []);
  const path = fixture({ after: card({ egress: { n: 10, hit: 10 }, label: "egress guard /Users/me/project" }) });
  const refusedPath = run(path.dir);
  assert.notEqual(refusedPath.status, 0);
  assert.deepEqual(refusedPath.files, []);
});

check("run twice: the second run is refused and leaves the first record untouched", () => {
  const { dir } = fixture();
  const out = join(work, `out-twice-${counter}`);
  const first = run(dir, [], { out });
  assert.equal(first.status, 0, first.stderr);
  const before = readFileSync(join(out, first.files[0]), "utf8");
  const second = run(dir, [], { out });
  assert.notEqual(second.status, 0, "a second run wrote a second record");
  assert.match(second.stderr, /already exists/);
  assert.deepEqual(readdirSync(out), first.files);
  assert.equal(readFileSync(join(out, first.files[0]), "utf8"), before);
});

// ---- review round 1 on #5731 (HOLD) ----

// M1: the numbers are a cached file; they count as measured at a commit only if the scorecard says it ran at a commit
// whose inputs equal that commit's inputs.
check("M1 a scorecard whose sha is a commit with different guard code than the named ref is refused as stale", () => {
  const control = fixture();
  assert.equal(run(control.dir).status, 0, "control: a fresh pair must be written");
  const stale = fixture({ afterSha: "c0" });
  const refused = run(stale.dir);
  assert.notEqual(refused.status, 0, "a card run before the guard changed was published as measured at the later commit");
  assert.match(refused.stderr, /stale|not measured at|inputs/i);
  assert.match(refused.stderr, /after commit/);
  assert.deepEqual(refused.files, []);
  const staleBefore = fixture({ staleBefore: true });
  const refusedBefore = run(staleBefore.dir);
  assert.notEqual(refusedBefore.status, 0, "the before side was not checked for staleness");
  assert.match(refusedBefore.stderr, /before commit/);
  assert.deepEqual(refusedBefore.files, []);
});

check("M1 a scorecard sha that is missing, malformed or not in the repository is refused", () => {
  for (const [name, options] of [
    ["not in the repository (the squash case)", { afterSha: "e1bc505" }],
    ["not hex", { afterSha: "main" }],
    ["path-like", { afterSha: "../../etc" }],
    ["too short", { afterSha: "abc" }],
    ["absent", { noSha: true }],
  ]) {
    const { dir } = fixture(options);
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `${name} produced a record`);
    assert.match(refused.stderr, /sha/i, name);
    assert.deepEqual(refused.files, [], name);
  }
});

check("M1 a guard registration change after the scorecard ran makes it stale (the path filter does not run the scorecard for it)", () => {
  for (const [name, afterFiles] of [
    ["hooks.json", { [HOOKS_JSON]: "{ \"unregistered\": true }\n" }],
    ["a guard source file", { "src/hooks/src/entries/other.ts": "// a new entry\n" }],
  ]) {
    const { dir } = fixture({ afterFiles });
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `${name} changed after the card ran and a record was written`);
    assert.deepEqual(refused.files, [], name);
  }
  const harmless = fixture({ afterFiles: { "src/hooks/src/entries/other.test.ts": "// a unit test, not the guard\n", "docs/notes.md": "text\n" } });
  assert.equal(run(harmless.dir).status, 0, "control: a unit test file and a doc after the card ran must not make it stale");
});

// M3 (round 2): the runner and the build decide the numbers too. A change to either after the card ran, in a commit
// that does not run the scorecard, must make the card stale.
check("M3 an edit to the hook runner, the output guard or a build input after the card ran makes it stale", () => {
  assert.equal(run(fixture().dir).status, 0, "control: the pair with no such edit must be written");
  for (const path of RUNNER_AND_BUILD) {
    const { dir } = fixture({ afterFiles: { [path]: `// ${path} replaced after the scorecard ran\n` } });
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `${path} changed after the card ran and a record was written`);
    assert.match(refused.stderr, /stale/, path);
    assert.deepEqual(refused.files, [], path);
  }
});

check("M3 the review scenario: the runner and output guard replaced in the same commit as the card", () => {
  const { dir } = fixture({ afterFiles: {
    "src/hooks/bin/run-hook.mjs": "// a runner that never ran a case\n",
    "src/hooks/bin/output-guard.mjs": "// an output guard that drops deny verdicts\n",
  } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a record said measured at a commit whose runner never ran a case");
  assert.deepEqual(refused.files, []);
});

// S3 (round 2): the suites behind the mutant control are evidence too.
check("S3 weakening a mutant control suite after the card ran makes it stale, while another unit test does not", () => {
  for (const path of MUTANT_SUITES) {
    const { dir } = fixture({ afterFiles: { [path]: `// ${path} with an it.skip\n` } });
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `${path} was weakened after the card ran and a record was written`);
    assert.match(refused.stderr, /stale/, path);
    assert.deepEqual(refused.files, [], path);
  }
  const other = fixture({ afterFiles: { "src/hooks/src/__tests__/unit/unrelated.test.ts": "// unrelated unit test\n" } });
  assert.equal(run(other.dir).status, 0, "control: an unrelated unit test must not stale the card");
});

// N6 (round 2): the case count message names the instrument, not only the scripts.
check("N6 a different case count with the same instrument says the instrument is the same", () => {
  const { dir } = fixture({ after: card({ egress: { n: 12, hit: 12 } }), guardAfter: "v1" });
  const refused = run(dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /while the instrument is the same/);
});

// S5 (round 3): a card must say it came from a clean tree.
check("S5 a committed card that is dirty, or does not say, is refused (control: dirty false is written)", () => {
  assert.equal(run(fixture().dir).status, 0, "control: dirty false must be written");
  for (const [name, options] of [
    ["dirty true at the after commit", { after: card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 }, dirty: true }) }],
    ["dirty true at the before commit", { before: card({ dirty: true }) }],
    ["no dirty field (a card from an older producer)", { noDirty: true }],
    ["dirty as a string", { after: card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 }, dirty: "false" }) }],
  ]) {
    const refused = run(fixture(options).dir);
    assert.notEqual(refused.status, 0, `${name} produced a record`);
    assert.match(refused.stderr, /dirty/, name);
    assert.deepEqual(refused.files, [], name);
  }
});

check("a flag that takes no value is refused when it is given one (it must not silently count as absent)", () => {
  const { dir } = fixture();
  for (const flag of ["--measure", "--rebaselined"]) {
    const refused = run(dir, [flag, "yes"]);
    assert.equal(refused.status, 2, `${flag} yes was accepted`);
    assert.deepEqual(refused.files, [], flag);
  }
});

// N4 (review of #5732): the producer's own helper is part of what made the card.
check("N4 an edit to the producer's dirty helper after the card ran makes the card stale", () => {
  const { dir } = fixture({ afterFiles: { "scripts/ci/guard-scorecard-dirty.mjs": "// the helper changed after the card ran\n" } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a change to the helper after the card ran was accepted");
  assert.match(refused.stderr, /stale/);
  assert.deepEqual(refused.files, []);
});

// M2: the cases are the instrument. Swapping cases with the scripts unchanged must not look like one instrument.
check("M2 a changed case file or runner between the refs is a different instrument: refused, and a re-baselined run shows no delta", () => {
  for (const touch of CASE_FILES) {
    const { dir } = fixture({ touch, guardAfter: "v1" });
    const refused = run(dir);
    assert.notEqual(refused.status, 0, `${touch} changed and the digests still matched`);
    assert.match(refused.stderr, /instrument digests differ/, touch);
    assert.deepEqual(refused.files, [], touch);
    const allowed = run(dir, ["--rebaselined"]);
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(publishDecision(allowed.record, PATCH).show, false, `${touch}: a delta made by changing the cases was shown`);
  }
});

check("M2 same count, swapped cases: the exact failure scenario from the review is not shown as a delta", () => {
  const { dir } = fixture({ touch: CASE_FILES[0], guardAfter: "v1", after: card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 3 } }) });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "8 of 10 then 10 of 10 with edited cases was published as one instrument reading both");
  assert.deepEqual(refused.files, []);
});

check("M2 the digest covers the case files: it differs between two refs that differ only in a case file", () => {
  const { dir } = fixture({ touch: CASE_FILES[2], guardAfter: "v1" });
  const record = run(dir, ["--rebaselined"]).record;
  assert.notEqual(record.instrument.digest, record.instrument.digest_before);
  const same = run(fixture({ guardAfter: "v1" }).dir).record;
  assert.equal(same.instrument.digest, same.instrument.digest_before, "control: identical inputs must give identical digests");
});

// S1: the control must be able to fail.
check("S1 the two controls that can fail are required by name at both commits", () => {
  for (const missing of [CONTROL_ORDINARY, CONTROL_MUTANT]) {
    const without = REAL_CONTROLS.filter((control) => control.name !== missing).map((control) => ({ ...control }));
    for (const where of ["before", "after"]) {
      const { dir } = fixture(where === "before" ? { before: card({ controls: without }) } : { after: card({ controls: without, egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 } }) });
      const refused = run(dir);
      assert.notEqual(refused.status, 0, `a scorecard without the control "${missing}" at the ${where} commit was accepted`);
      assert.match(refused.stderr, /control/);
      assert.deepEqual(refused.files, [], missing);
    }
  }
  const oneControl = fixture({ after: card({ controls: [{ name: "x", ok: true }], egress: { n: 10, hit: 10 } }) });
  assert.notEqual(run(oneControl.dir).status, 0, "a scorecard with one unrelated control was accepted");
});

check("S1 a required control that is present but not ok is refused (the control can fail)", () => {
  for (const target of [CONTROL_ORDINARY, CONTROL_MUTANT]) {
    const failing = REAL_CONTROLS.map((control) => ({ ...control, ok: control.name === target ? false : control.ok }));
    const { dir } = fixture({ after: card({ controls: failing, egress: { n: 10, hit: 10 } }) });
    const refused = run(dir);
    assert.notEqual(refused.status, 0, target);
    assert.deepEqual(refused.files, [], target);
  }
});

// S2: the false positive list is half the feature.
check("S2 a false positive list whose length disagrees with the allow count is refused, on either side", () => {
  for (const [where, extra] of [["after", {}], ["before", {}]]) {
    const bad = card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 3 } });
    bad.guards.egress.falsePositives = ["only one"];
    const { dir } = fixture(where === "after" ? { after: bad } : { before: bad });
    const refused = run(dir, ["--side", "allow", "--min-delta", "1"]);
    assert.notEqual(refused.status, 0, `a false positive list of 1 against a count of 3 was accepted at the ${where} commit`);
    assert.match(refused.stderr, /false positive list/);
    assert.deepEqual(refused.files, [], where);
    void extra;
  }
});

// NITs taken: N1 (the test must reach the layer it names), N2, N3.
check("N1 gap wording that passes the label pattern is still caught by the record rules", () => {
  const { dir } = fixture({ after: card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 }, label: "egress gap to target" }) });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a label with gap wording reached a record");
  assert.deepEqual(refused.files, []);
});

check("N2 a guard renamed between the two commits is refused, not labelled with the new name", () => {
  const { dir } = fixture({ before: card({ label: "egress guard" }), after: card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 }, label: "network egress guard" }) });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a renamed guard produced a record");
  assert.match(refused.stderr, /label/);
  assert.deepEqual(refused.files, []);
});

check("N3 --rebaselined is refused when the two digests are equal (it would be a delta marked as re-baselined)", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--rebaselined"]);
  assert.notEqual(refused.status, 0, "rebaselined was accepted on identical instruments");
  assert.match(refused.stderr, /rebaselined/);
  assert.deepEqual(refused.files, []);
});

check("the writer has no network code and starts only git and, in measure mode, the commit's own producer", () => {
  const source = readFileSync(WRITER, "utf8");
  for (const banned of ["node:http", "node:https", "node:net", "node:tls", "node:dns", "node:dgram", "fetch(", "XMLHttpRequest", "WebSocket", "undici"]) {
    assert.equal(source.includes(banned), false, `the writer mentions ${banned}`);
  }
  const calls = [...source.matchAll(/execFileSync\(\s*"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(calls.length > 0, "presence claim failed: no child process call was found, so the check proves nothing");
  assert.deepEqual([...new Set(calls)], ["git"]);
  // The one other child: node running the producer of the commit being measured, with the mutants and the write
  // option, in a scratch checkout. Any other spawn is a new capability and has to change this test on purpose.
  const spawns = [...source.matchAll(/spawnSync\(([^,]+),\s*\[([^\]]*)\]/g)].map((match) => [match[1].trim(), match[2].trim()]);
  assert.deepEqual(spawns, [["process.execPath", 'join(scratch, PRODUCER), "--mutants", "--write"']]);
  assert.match(source, /const PRODUCER = "scripts\/ci\/guard-scorecard\.mjs";/);
});

console.log(failed === 0 ? "\nAll measured guard scorecard checks passed" : `\n${failed} measured guard scorecard check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
