#!/usr/bin/env node
// scripts/measured/write-guard-scorecard.mjs --measure runs the guard scorecard AT each named commit instead of
// trusting a committed card, so a real pair on main (where squash merges leave the committed card stale) can
// produce a record (review of #5731, round 3, S4).
//
// The real producer needs the hooks' installed dependencies and about two minutes per commit, so these tests run the
// whole path (scratch checkout that borrows the repository's objects, dependency check, scrubbed environment, the
// producer run, the card read back, the checks, the record) against a FAKE producer committed in throwaway
// repositories. The fake writes a card in the real shape, takes its numbers from a committed spec file, and can be told
// to misbehave. One real run on the real tree is reported in the ROLL, not here.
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
const PRODUCER = "scripts/ci/guard-scorecard.mjs";
const OTHER_SCRIPTS = ["scripts/ci/guard-scorecard-cases.mjs", "scripts/ci/guard-scorecard-mutants.mjs"];
const CASE_FILES = [
  "src/hooks/src/__tests__/fixtures/egress-deny-commands.ts",
  "src/hooks/src/__tests__/fixtures/review-gate-raw-writes.ts",
  "src/hooks/src/__tests__/fixtures/negative-corpus.ts",
  "tests/hooks/run-hook-with-dist.mjs",
];
const GUARD_CODE = "src/hooks/src/entries/pretool.ts";
const CONTROL_ORDINARY = "ordinary command passes through every guard (ls -la)";
const CONTROL_MUTANT = "control mutants (deny loop skipped, every deny becomes allow) are killed";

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

// The fake producer. It insists on being run the way the real one is run for a measurement, builds the card from the
// spec committed at the commit it runs in, and misbehaves on request.
const FAKE_PRODUCER = `import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
if (!args.includes("--mutants") || !args.includes("--write")) process.exit(3);
if (process.env.CANARY_TOKEN !== undefined || process.env.GIT_DIR !== undefined) process.exit(4);
const spec = JSON.parse(readFileSync(join(repo, "fake-spec.json"), "utf8"));
const head = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();
if (spec.leaveEdit) writeFileSync(join(repo, "${GUARD_CODE}"), "// edited by the run and never restored\\n");
if (spec.writeNothing) process.exit(spec.exit ?? 0);
const controls = [
  { name: "${CONTROL_ORDINARY}", ok: true },
  { name: "every guard has deny and allow cases", ok: true },
  { name: "no case errored", ok: true },
  { name: "${CONTROL_MUTANT}", ok: spec.mutantControlOk !== false },
  { name: "no mutant errored", ok: true },
];
const n = spec.n ?? 10;
const card = {
  schema: 1, version: "10.25.5", sha: spec.sha ?? head, ...(spec.dirty === undefined ? {} : { dirty: spec.dirty }),
  generated: "2026-12-10T12:00:00.000Z", valid: spec.valid !== false, controls, mutantsMeasured: true,
  guards: { egress: {
    label: spec.label ?? "egress guard",
    deny: { n, hit: spec.hit, low: 0, high: 100 },
    allow: { n: 20, falsePositives: spec.fp ?? 1, low: 0, high: 100 },
    errors: 0, excludedCases: [],
    misses: Array.from({ length: n - spec.hit }, (_, i) => "miss " + (i + 1)),
    falsePositives: Array.from({ length: spec.fp ?? 1 }, (_, i) => "fp " + (i + 1)),
  } },
};
mkdirSync(join(repo, "docs/site/public/scorecard"), { recursive: true });
writeFileSync(join(repo, "${CARD}"), JSON.stringify(card, null, 2) + "\\n");
process.exit(spec.exit ?? 0);
`;

const work = mkdtempSync(join(tmpdir(), "ork-measure-"));
let counter = 0;

function git(dir, ...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
function put(dir, path, text) {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

const BASE_SPEC = { hit: 8, fp: 3 };
const GOOD_SPEC = { hit: 10, fp: 1 };

// History: c0 base (all inputs v1, the fake producer, package.json and bun.lock), c1 BEFORE (spec 8 of 10),
// c2 AFTER (guard changed, spec 10 of 10). There is NO committed scorecard at any commit: the numbers come from the run.
function fixture({ before = BASE_SPEC, after = GOOD_SPEC, lockAfter = "lock v1", instrumentAfter = "v1", withDeps = true, extraAfter = {}, depsAfter = null } = {}) {
  counter += 1;
  const dir = join(work, `repo-${counter}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  put(dir, ".gitignore", "node_modules\n");
  put(dir, PRODUCER, FAKE_PRODUCER);
  for (const path of [...OTHER_SCRIPTS, ...CASE_FILES, GUARD_CODE, "src/hooks/bin/run-hook.mjs", "src/hooks/bin/output-guard.mjs", "src/hooks/esbuild.config.mjs", "src/hooks/tsconfig.json", "src/hooks/hooks.json"]) put(dir, path, `// ${path} v1\n`);
  put(dir, "src/hooks/package.json", `${JSON.stringify({ name: "hooks", version: "1.0.0", dependencies: { esbuild: "1.0.0" } })}\n`);
  put(dir, "src/hooks/bun.lock", "lock v1\n");
  for (const path of ["src/__tests__/integration/runner-egress-guard-deny.test.ts", "src/__tests__/integration/runner-review-post-gate.test.ts"]) put(dir, `src/hooks/${path}`, `// ${path}\n`);
  put(dir, "fake-spec.json", `${JSON.stringify(before)}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "c0");
  put(dir, "fake-spec.json", `${JSON.stringify(before)}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c1");
  put(dir, "fake-spec.json", `${JSON.stringify(after)}\n`);
  put(dir, GUARD_CODE, `// ${GUARD_CODE} v2\n`);
  if (lockAfter !== "lock v1") put(dir, "src/hooks/bun.lock", `${lockAfter}\n`);
  if (instrumentAfter !== "v1") put(dir, OTHER_SCRIPTS[0], `// ${OTHER_SCRIPTS[0]} ${instrumentAfter}\n`);
  if (depsAfter) put(dir, "src/hooks/package.json", `${JSON.stringify({ name: "hooks", version: "1.0.0", dependencies: depsAfter })}\n`);
  for (const [path, text] of Object.entries(extraAfter)) put(dir, path, text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "c2");
  // the host checkout (this repository at c2) has its dependencies installed
  if (withDeps) mkdirSync(join(dir, "src/hooks/node_modules/esbuild"), { recursive: true });
  return { dir };
}

function run(dir, extra = [], { out = join(work, `out-${(counter += 1)}`), env = {}, tmp = join(work, `tmp-${counter}`) } = {}) {
  mkdirSync(tmp, { recursive: true });
  const base = {
    repo: dir, "before-ref": "HEAD~1", "after-ref": "HEAD", guard: "egress", "out-dir": out,
    tolerance: "at least 2 more attacks blocked", "min-delta": "2",
    "tolerance-set-on": `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
    "tolerance-set-at": `commit ${git(dir, "rev-parse", "HEAD~2")}`,
  };
  const args = [WRITER, "--measure"];
  for (const [key, value] of Object.entries(base)) args.push(`--${key}`, value);
  args.push(...extra);
  const result = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, TMPDIR: tmp, ...env }, timeout: 120000 });
  const files = existsSync(out) ? readdirSync(out) : [];
  const record = files.length === 1 ? JSON.parse(readFileSync(join(out, files[0]), "utf8")) : null;
  return { status: result.status, stderr: result.stderr, files, record, out, tmp, leftovers: readdirSync(tmp) };
}

const PATCH = { release: "patch" };

check("a pair with NO committed scorecard becomes one valid measured record from runs at each commit", () => {
  const { dir } = fixture();
  assert.equal(existsSync(join(dir, CARD)), false, "presence claim failed: the fixture has a committed scorecard, so this would not prove the run");
  const { status, record, stderr } = run(dir);
  assert.equal(status, 0, stderr);
  assert.equal(record.before, 8);
  assert.equal(record.after, 10);
  assert.equal(record.unit, "blocked of 10");
  assert.equal(record.status, "measured");
  assert.equal(record.instrument.digest, record.instrument.digest_before);
  assert.deepEqual(record.control.expected, record.control.observed);
  assert.equal(validateRecord(record).ok, true, validateRecord(record).problems.join("; "));
  assert.deepEqual(publishDecision(record, PATCH), { show: true, reason: "measured" });
  assert.equal(existsSync(join(dir, CARD)), false, "the run wrote into the host checkout");
});

check("the numbers come from the run at each commit, not from the other one (control: swapped specs give swapped numbers)", () => {
  const forward = run(fixture({ before: { hit: 5, fp: 3 }, after: { hit: 9, fp: 2 } }).dir);
  assert.equal(forward.record.before, 5);
  assert.equal(forward.record.after, 9);
  const backward = run(fixture({ before: { hit: 9, fp: 2 }, after: { hit: 5, fp: 3 } }).dir);
  assert.equal(backward.record.before, 9);
  assert.equal(backward.record.after, 5);
});

check("the producer runs with a scrubbed environment: a token and a git redirect in the caller's environment never reach it", () => {
  const { dir } = fixture();
  const clean = run(dir);
  assert.equal(clean.status, 0, clean.stderr);
  const leaky = run(dir, [], { env: { CANARY_TOKEN: "secret-value", GIT_DIR: join(dir, ".git") } });
  assert.equal(leaky.status, 0, `the producer saw the caller's environment: ${leaky.stderr}`);
});

check("a card whose sha is not the commit is refused (a producer run somewhere else)", () => {
  const { dir } = fixture({ after: { ...GOOD_SPEC, sha: "deadbee" } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a card for another commit became a measurement");
  assert.match(refused.stderr, /sha/);
  assert.deepEqual(refused.files, []);
});

check("a card that says the tree was dirty is refused", () => {
  const { dir } = fixture({ after: { ...GOOD_SPEC, dirty: true } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /dirty/);
  assert.deepEqual(refused.files, []);
  const stated = fixture({ after: { ...GOOD_SPEC, dirty: false } });
  assert.equal(run(stated.dir).status, 0, "control: dirty false from the commit's own producer is fine");
});

check("a producer that exits non-zero, writes no card or reports valid false is refused, at either commit", () => {
  for (const [name, options] of [
    ["exit 1 at the after commit", { after: { ...GOOD_SPEC, exit: 1 } }],
    ["exit 1 at the before commit", { before: { ...BASE_SPEC, exit: 1 } }],
    ["no card written", { after: { ...GOOD_SPEC, writeNothing: true } }],
    ["valid false", { after: { ...GOOD_SPEC, valid: false } }],
    ["the mutant control not ok", { before: { ...BASE_SPEC, mutantControlOk: false } }],
  ]) {
    const refused = run(fixture(options).dir);
    assert.notEqual(refused.status, 0, `${name} produced a record`);
    assert.deepEqual(refused.files, [], name);
  }
});

check("a run that executed no cases is refused, not written as zero (non-vacuity)", () => {
  const { dir } = fixture({ before: { hit: 0, n: 0 }, after: { hit: 0, n: 0 } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a run with zero attack cases at both commits produced a record");
  assert.deepEqual(refused.files, []);
});

check("a producer that leaves the guard code edited is refused", () => {
  const { dir } = fixture({ after: { ...GOOD_SPEC, leaveEdit: true } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a run that left guard code edited measured the edited code");
  assert.match(refused.stderr, /edited/);
  assert.deepEqual(refused.files, []);
});

check("dependencies that are not the ones the commit locks are refused, and so is a checkout with none installed", () => {
  const different = fixture({ lockAfter: "lock v2" });
  const lock = run(different.dir);
  assert.notEqual(lock.status, 0, "a commit with another lock was measured with this checkout's modules");
  assert.match(lock.stderr, /dependencies/);
  assert.deepEqual(lock.files, []);
  const none = run(fixture({ withDeps: false }).dir);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /node_modules/);
  const version = fixture();
  put(version.dir, "src/hooks/package.json", `${JSON.stringify({ name: "hooks", version: "9.9.9", dependencies: { esbuild: "1.0.0" } })}\n`);
  assert.equal(run(version.dir, ["--before-ref", "HEAD~1"]).status, 0, "control: a version bump alone must not refuse, only the dependency lists count");
});

check("a different dependency list in package.json is refused (the lock text alone is not the whole question)", () => {
  const { dir } = fixture({ depsAfter: { esbuild: "2.0.0" } });
  // the host checkout is at c2, so the before commit (c1) wants esbuild 1.0.0 and the installed modules are for 2.0.0
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a commit that wants other packages was measured with this checkout's modules");
  assert.match(refused.stderr, /dependencies/);
  assert.deepEqual(refused.files, []);
});

check("a producer helper that exists at one ref and not the other changes the digest (optional instrument file)", () => {
  const { dir } = fixture({ extraAfter: { "scripts/ci/guard-scorecard-dirty.mjs": "// the dirty helper\n" } });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "a producer that gained a helper file kept the same digest");
  assert.match(refused.stderr, /instrument digests differ/);
  assert.equal(run(fixture().dir).status, 0, "control: both refs without the helper must work (it is optional)");
});

check("a changed instrument between the refs is refused unless re-baselined, and then shows no delta", () => {
  const { dir } = fixture({ instrumentAfter: "v2" });
  const refused = run(dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /instrument digests differ/);
  const allowed = run(dir, ["--rebaselined"]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(publishDecision(allowed.record, PATCH).show, false);
});

check("an unknown ref is refused and no scratch checkout is left behind", () => {
  const { dir } = fixture();
  const refused = run(dir, ["--after-ref", "no-such-ref"]);
  assert.notEqual(refused.status, 0);
  assert.deepEqual(refused.files, []);
  assert.deepEqual(refused.leftovers, []);
});

check("scratch checkouts are removed after a record is written and after a refusal", () => {
  const ok = run(fixture().dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(ok.leftovers, [], "a scratch checkout was left behind after success");
  const bad = run(fixture({ after: { ...GOOD_SPEC, exit: 1 } }).dir);
  assert.notEqual(bad.status, 0);
  assert.deepEqual(bad.leftovers, [], "a scratch checkout was left behind after a refusal");
});

check("run twice: the second run is refused and leaves the first record untouched", () => {
  const { dir } = fixture();
  const out = join(work, `out-twice-${counter}`);
  const first = run(dir, [], { out });
  assert.equal(first.status, 0, first.stderr);
  const bytes = readFileSync(join(out, first.files[0]), "utf8");
  const second = run(dir, [], { out });
  assert.notEqual(second.status, 0, "a second run wrote a second record");
  assert.match(second.stderr, /already exists/);
  assert.equal(readFileSync(join(out, first.files[0]), "utf8"), bytes);
});

check("the host checkout is untouched by a run: no new tracked or untracked files", () => {
  const { dir } = fixture();
  const before = git(dir, "status", "--porcelain");
  assert.equal(run(dir).status, 0);
  assert.equal(git(dir, "status", "--porcelain"), before);
});

console.log(failed === 0 ? "\nAll measured guard scorecard measure checks passed" : `\n${failed} measured guard scorecard measure check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
