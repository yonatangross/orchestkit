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
function card({ egress = { n: 10, hit: 8 }, allow = { n: 20, falsePositives: 3 }, valid = true, mutantsMeasured = true, controls, schema = 1, guards, label = "egress guard", errors = 0 } = {}) {
  return {
    schema,
    version: "10.25.5",
    sha: "e1bc505",
    generated: "2026-12-09T12:19:55.511Z",
    valid,
    controls: controls ?? [{ name: "ordinary command passes through every guard", ok: true }, { name: "every guard has deny and allow cases", ok: true }, { name: "no case errored", ok: true }],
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

// before: 8 of 10 attacks blocked, 3 of 20 ordinary commands blocked by mistake.
// after:  10 of 10 attacks blocked, 1 of 20 ordinary commands blocked by mistake.
function fixture({ before = card(), after = card({ egress: { n: 10, hit: 10 }, allow: { n: 20, falsePositives: 1 } }), instrumentAfter = "v1" } = {}) {
  counter += 1;
  const dir = join(work, `repo-${counter}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const path of SCRIPTS) put(dir, path, `// ${path} v1\n`);
  put(dir, CARD, `${JSON.stringify(before, null, 2)}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "before");
  put(dir, CARD, `${JSON.stringify(after, null, 2)}\n`);
  if (instrumentAfter !== "v1") put(dir, SCRIPTS[1], `// ${SCRIPTS[1]} ${instrumentAfter}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "after");
  return { dir };
}

function run(dir, extra = [], { out = join(work, `out-${(counter += 1)}`), omit = [] } = {}) {
  const base = {
    repo: dir, "before-ref": "HEAD~1", "after-ref": "HEAD", guard: "egress", "out-dir": out,
    tolerance: "at least 2 more attacks blocked", "min-delta": "2",
    "tolerance-set-on": `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
    "tolerance-set-at": `commit ${git(dir, "rev-parse", "HEAD~1")}`,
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
  assert.deepEqual(record.control.expected, [3, 3]);
  assert.deepEqual(record.control.observed, [3, 3]);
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
  const bad = [{ name: "ordinary command passes through every guard", ok: true }, { name: "no case errored", ok: false }];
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
  const noFile = run(dir, ["--before-ref", "HEAD~2"]);
  assert.notEqual(noFile.status, 0);
  assert.deepEqual(noFile.files, []);
  const broken = fixture();
  put(broken.dir, CARD, "{ not json");
  git(broken.dir, "add", ".");
  git(broken.dir, "commit", "-q", "-m", "broken");
  const refused = run(broken.dir, ["--before-ref", "HEAD~2", "--after-ref", "HEAD"]);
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

check("the writer has no network code and starts only git", () => {
  const source = readFileSync(WRITER, "utf8");
  for (const banned of ["node:http", "node:https", "node:net", "node:tls", "node:dns", "node:dgram", "fetch(", "XMLHttpRequest", "WebSocket", "undici"]) {
    assert.equal(source.includes(banned), false, `the writer mentions ${banned}`);
  }
  const calls = [...source.matchAll(/execFileSync\(\s*"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(calls.length > 0, "presence claim failed: no child process call was found, so the check proves nothing");
  assert.deepEqual([...new Set(calls)], ["git"]);
});

console.log(failed === 0 ? "\nAll measured guard scorecard checks passed" : `\n${failed} measured guard scorecard check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
