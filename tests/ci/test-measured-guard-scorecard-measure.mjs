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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishDecision, validateRecord } from "../../scripts/lib/measured-record.mjs";
import { requireCleanScratch } from "../../scripts/measured/write-guard-scorecard.mjs";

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
// The real destructive guard (src/hooks/src/lib/delete-scope.ts) allows any recursive delete under the OS temp dir,
// /tmp and /var/tmp, so a producer whose world lives there measures the destructive guard wrongly. The fake enforces
// the same rule the real one is subject to: it refuses to run inside such a place.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const inside = (path, root) => path === root || path.startsWith(root.endsWith("/") ? root : root + "/");
for (const root of [tmpdir(), "/tmp", "/var/tmp"].map(real)) if (inside(real(repo), root)) process.exit(5);
// vitest writes its cache next to the installed modules; the fake does the same, so a link into the host would leak
if (spec.writeCache) { mkdirSync(join(repo, "src/hooks/node_modules/.vite/vitest"), { recursive: true }); writeFileSync(join(repo, "src/hooks/node_modules/.vite/vitest/cache.json"), "{}"); }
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

// A lock file in the shape bun writes (JSON with trailing commas). Platform packages carry os and cpu in their metadata.
function lockText(esbuild = "1.0.0", extra = {}) {
  const entries = { esbuild: [`esbuild@${esbuild}`, "", {}, "sha512-x"], ...extra };
  const body = Object.entries(entries).map(([name, value]) => `    ${JSON.stringify(name)}: ${JSON.stringify(value)},`).join("\n");
  return `{\n  "lockfileVersion": 2,\n  "packages": {\n${body}\n  },\n}\n`;
}

// The scratch checkouts must not sit in the OS temp dir. The test runner puts HOME there, so the caches of
// these runs live in the ignored .cache folder of this repository.
const CACHE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..", ".cache", `ork-measure-tests-${process.pid}`);
mkdirSync(CACHE_ROOT, { recursive: true });
process.on("exit", () => rmSync(CACHE_ROOT, { recursive: true, force: true }));

const BASE_SPEC = { hit: 8, fp: 3 };
const GOOD_SPEC = { hit: 10, fp: 1 };

// History: c0 base (all inputs v1, the fake producer, package.json and bun.lock), c1 BEFORE (spec 8 of 10),
// c2 AFTER (guard changed, spec 10 of 10). There is NO committed scorecard at any commit: the numbers come from the run.
function fixture({ before = BASE_SPEC, after = GOOD_SPEC, lockAfter = null, instrumentAfter = "v1", withDeps = true, extraAfter = {}, depsAfter = null, installed = "1.0.0", lockExtra = {}, hostModules = {} } = {}) {
  counter += 1;
  const dir = join(work, `repo-${counter}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  put(dir, ".gitignore", "node_modules\n");
  put(dir, PRODUCER, FAKE_PRODUCER);
  for (const path of [...OTHER_SCRIPTS, ...CASE_FILES, GUARD_CODE, "src/hooks/bin/run-hook.mjs", "src/hooks/bin/output-guard.mjs", "src/hooks/esbuild.config.mjs", "src/hooks/tsconfig.json", "src/hooks/hooks.json"]) put(dir, path, `// ${path} v1\n`);
  put(dir, "src/hooks/package.json", `${JSON.stringify({ name: "hooks", version: "1.0.0", dependencies: { esbuild: "1.0.0" } })}\n`);
  put(dir, "src/hooks/bun.lock", lockText("1.0.0", lockExtra));
  for (const path of ["src/__tests__/integration/runner-egress-guard-deny.test.ts", "src/__tests__/integration/runner-review-post-gate.test.ts"]) put(dir, `src/hooks/${path}`, `// ${path}\n`);
  put(dir, "fake-spec.json", `${JSON.stringify(before)}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "c0");
  put(dir, "fake-spec.json", `${JSON.stringify(before)}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c1");
  put(dir, "fake-spec.json", `${JSON.stringify(after)}\n`);
  put(dir, GUARD_CODE, `// ${GUARD_CODE} v2\n`);
  if (lockAfter !== null) put(dir, "src/hooks/bun.lock", lockAfter);
  if (instrumentAfter !== "v1") put(dir, OTHER_SCRIPTS[0], `// ${OTHER_SCRIPTS[0]} ${instrumentAfter}\n`);
  if (depsAfter) put(dir, "src/hooks/package.json", `${JSON.stringify({ name: "hooks", version: "1.0.0", dependencies: depsAfter })}\n`);
  for (const [path, text] of Object.entries(extraAfter)) put(dir, path, text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "c2");
  // the host checkout (this repository at c2) has its dependencies installed
  if (withDeps) {
    put(dir, "src/hooks/node_modules/esbuild/package.json", `${JSON.stringify({ name: "esbuild", version: installed })}\n`);
    for (const [name, version] of Object.entries(hostModules)) put(dir, `src/hooks/node_modules/${name}/package.json`, `${JSON.stringify({ name, version })}\n`);
  }
  return { dir };
}

function run(dir, extra = [], { out = join(work, `out-${(counter += 1)}`), env = {}, tmp = join(work, `tmp-${counter}`), cache = join(CACHE_ROOT, `c${counter}`) } = {}) {
  mkdirSync(tmp, { recursive: true });
  mkdirSync(cache, { recursive: true });
  const base = {
    repo: dir, "before-ref": "HEAD~1", "after-ref": "HEAD", guard: "egress", "out-dir": out,
    tolerance: "at least 2 more attacks blocked", "min-delta": "2",
    "tolerance-set-on": `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
    "tolerance-set-at": `commit ${git(dir, "rev-parse", "HEAD~2")}`,
  };
  const args = [WRITER, "--measure"];
  for (const [key, value] of Object.entries(base)) args.push(`--${key}`, value);
  args.push(...extra);
  const result = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, TMPDIR: tmp, XDG_CACHE_HOME: cache, ...env }, timeout: 120000 });
  const files = existsSync(out) ? readdirSync(out) : [];
  const record = files.length === 1 ? JSON.parse(readFileSync(join(out, files[0]), "utf8")) : null;
  const scratchBase = join(cache, "ork-measure");
  const leftovers = [...readdirSync(tmp), ...(existsSync(scratchBase) ? readdirSync(scratchBase) : [])];
  return { status: result.status, stderr: result.stderr, files, record, out, tmp, cache, leftovers };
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
  const different = fixture({ lockAfter: lockText("2.0.0") });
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

// ---- review of #5732 (HOLD), round 1 ----

// M1: the destructive guard allows any recursive delete under the OS temp dir, /tmp and /var/tmp. The producer builds
// its world under the checkout it runs in, so a scratch checkout in one of those places measures the destructive
// guard wrongly (the reviewer's real run wrote 7 of 14 as measured where the committed card says 14 of 14).
function insidePath(path, root) {
  return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

check("M1 the scratch checkout is not in a place the destructive guard treats as disposable (the fake producer refuses to run there)", () => {
  const { dir } = fixture();
  const ok = run(dir);
  assert.equal(ok.status, 0, `a run with the cache outside the temp dirs failed: ${ok.stderr}`);
  assert.equal(insidePath(realpathSync(CACHE_ROOT), realpathSync(tmpdir())), false, "presence claim failed: the test cache itself is under the temp dir, so this proves nothing");
});

check("M1 a cache location inside the temp dir, /tmp or /var/tmp is refused by the writer itself, before any producer runs", () => {
  const { dir } = fixture();
  const tmp = join(work, `tmp-m1-${counter}`);
  mkdirSync(tmp, { recursive: true });
  for (const [name, cache] of [
    ["inside the producer TMPDIR", join(tmp, "cache")],
    ["inside /tmp", join("/tmp", `ork-m1-${process.pid}`)],
    ["inside /var/tmp", join("/var/tmp", `ork-m1-${process.pid}`)],
  ]) {
    mkdirSync(cache, { recursive: true });
    const refused = run(dir, [], { tmp, cache });
    try {
      assert.notEqual(refused.status, 0, `${name}: a scratch checkout in a disposable place was measured`);
      assert.match(refused.stderr, /disposable/, `${name}: the refusal did not come from the writer's own location check (stderr: ${refused.stderr})`);
      assert.match(refused.stderr, /^write-guard-scorecard: /, `${name}: the refusal is not a plain message`);
      assert.doesNotMatch(refused.stderr, /\n\s+at /, `${name}: the refusal reached the user as a stack trace`);
      assert.deepEqual(refused.files, [], name);
      const base = join(cache, "ork-measure");
      assert.deepEqual(existsSync(base) ? readdirSync(base) : [], [], `${name}: a scratch checkout was left behind`);
    } finally {
      if (name !== "inside the producer TMPDIR") rmSync(cache, { recursive: true, force: true });
    }
  }
});

check("M1 the writer's disposable places are the ones the destructive guard uses (coupling to src/hooks/src/lib/delete-scope.ts)", () => {
  const guard = readFileSync(join(ROOT, "src/hooks/src/lib/delete-scope.ts"), "utf8");
  const line = guard.split("\n").find((l) => l.includes("const allowed = ["));
  assert.ok(line, "presence claim failed: the allowed list was not found in delete-scope.ts, so the writer's list cannot be checked against it");
  assert.match(line, /\[\.\.\.roots, tmpdir\(\), '\/tmp', '\/var\/tmp'\]/, "delete-scope.ts allows other places now; update the writer's list and this test together");
  const source = readFileSync(WRITER, "utf8");
  assert.match(source, /\[tmpdir\(\), "\/tmp", "\/var\/tmp"/);
});

// S1: vitest writes its cache next to the installed modules; that must not land in the caller's tree.
function listing(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const stat = statSync(full);
      out.push(`${full.slice(root.length)}:${stat.isDirectory() ? "d" : stat.size}`);
      if (stat.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out;
}

check("S1 files the producer writes under node_modules (a vitest cache) do not land in the caller's checkout, ignored files included", () => {
  const { dir } = fixture({ after: { ...GOOD_SPEC, writeCache: true }, before: { ...BASE_SPEC, writeCache: true } });
  const modules = join(dir, "src/hooks/node_modules");
  // a cache the caller already has (for example from their own vitest run) must stay as it is
  put(dir, "src/hooks/node_modules/.vite/vitest/old.json", "{}");
  const before = listing(modules);
  const ran = run(dir);
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(listing(modules), before, "the run wrote into the caller's node_modules");
  assert.ok(before.length > 0, "presence claim failed: the host node_modules is empty, so the comparison proves nothing");
});

// S2: the clean check on the scratch checkout is the check that stands in for dirty false.
check("S2 requireCleanScratch refuses an edited file, an untracked file and a non-repository, and passes a clean checkout", () => {
  const { dir } = fixture();
  assert.doesNotThrow(() => requireCleanScratch(dir, "abc1234567"), "control: a clean checkout was refused");
  put(dir, "src/new-file.ts", "// untracked\n");
  assert.throws(() => requireCleanScratch(dir, "abc1234567"), /not clean/);
  const second = fixture().dir;
  put(second, GUARD_CODE, "// edited\n");
  assert.throws(() => requireCleanScratch(second, "abc1234567"), /not clean/);
  assert.throws(() => requireCleanScratch(join(work, "no-such-dir"), "abc1234567"), /not clean/);
});

check("S2 the writer calls the clean check on the scratch checkout before it starts the producer", () => {
  const source = readFileSync(WRITER, "utf8");
  // the call itself (indented, with its semicolon), not the exported function definition that has the same text
  const call = source.indexOf("\n  requireCleanScratch(scratch, sha);");
  const spawn = source.indexOf("spawnSync(process.execPath");
  assert.ok(call !== -1 && spawn !== -1, "presence claim failed: the call or the producer spawn was not found");
  assert.ok(call < spawn, "the producer starts before the scratch checkout is checked");
});

// S3: what is installed, not only what the lock file says.
check("S3 installed packages whose version differs from the locked one are refused, although the lock texts agree", () => {
  const { dir } = fixture({ installed: "0.9.0" });
  const refused = run(dir);
  assert.notEqual(refused.status, 0, "an old install was measured as the commit's dependencies");
  assert.match(refused.stderr, /installed/);
  assert.deepEqual(refused.files, []);
  assert.equal(run(fixture().dir).status, 0, "control: the matching install must work");
});

check("S3 a locked package that is not installed is refused unless the lock marks it platform specific", () => {
  const missing = fixture({ lockExtra: { "left-pad": ["left-pad@1.3.0", "", {}, "sha512-y"] } });
  const refused = run(missing.dir);
  assert.notEqual(refused.status, 0, "a locked package that is not installed was ignored");
  assert.match(refused.stderr, /not installed/);
  const platform = fixture({ lockExtra: { "@esbuild/freebsd-x64": ["@esbuild/freebsd-x64@1.0.0", "", { os: "freebsd", cpu: "x64" }, "sha512-z"] } });
  assert.equal(run(platform.dir).status, 0, "control: a platform package for another system is allowed to be absent");
});

check("S3 a lock with no packages is refused: nothing was checked (non-vacuity)", () => {
  const { dir } = fixture({ lockAfter: '{ "lockfileVersion": 2, "packages": {}, }\n' });
  const refused = run(dir, ["--before-ref", "HEAD", "--after-ref", "HEAD"]);
  assert.notEqual(refused.status, 0, "a lock with no packages passed the install check");
  assert.match(refused.stderr, /no (locked )?package/);
  const unreadable = fixture({ lockAfter: "not a lock file\n" });
  assert.notEqual(run(unreadable.dir, ["--before-ref", "HEAD", "--after-ref", "HEAD"]).status, 0, "an unreadable lock passed the install check");
});

// S4: the caller's global git configuration must not reach the scratch checkout.
check("S4 a global core.hooksPath and init.templateDir from the caller's home cannot run a hook in the scratch checkout", () => {
  const { dir } = fixture();
  const home = join(work, `home-s4-${counter}`);
  const hooks = join(home, "hooks");
  const template = join(home, "template");
  const marker = join(home, "hook-ran.txt");
  mkdirSync(hooks, { recursive: true });
  mkdirSync(join(template, "hooks"), { recursive: true });
  for (const hookDir of [hooks, join(template, "hooks")]) {
    for (const name of ["post-checkout", "post-commit", "post-merge"]) {
      writeFileSync(join(hookDir, name), `#!/bin/sh\necho ran >> "${marker}"\n`, { mode: 0o755 });
    }
  }
  writeFileSync(join(home, ".gitconfig"), `[core]\n\thooksPath = ${hooks}\n[init]\n\ttemplateDir = ${template}\n`);
  const ran = run(dir, [], { env: { HOME: home, GIT_CONFIG_GLOBAL: join(home, ".gitconfig") } });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(marker), false, "a hook from the caller's global git configuration ran in the scratch checkout");
});

check("S4 an empty git template is handled: no stack trace, the run works", () => {
  const { dir } = fixture();
  const home = join(work, `home-s4b-${counter}`);
  const emptyTemplate = join(home, "empty-template");
  mkdirSync(emptyTemplate, { recursive: true });
  writeFileSync(join(home, ".gitconfig"), `[init]\n\ttemplateDir = ${emptyTemplate}\n`);
  const ran = run(dir, [], { env: { HOME: home, GIT_CONFIG_GLOBAL: join(home, ".gitconfig") } });
  assert.equal(ran.status, 0, ran.stderr);
  assert.doesNotMatch(ran.stderr, /\n\s+at /);
});

check("S4 a commit that tracks a file where the modules directory goes is a refusal with a message, not a stack trace", () => {
  const { dir } = fixture();
  // build the commit with plumbing so the host checkout (which has real modules) is not disturbed
  const env = { ...process.env, GIT_INDEX_FILE: join(work, `index-s4-${counter}`) };
  const sh = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8", env });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  sh("read-tree", "HEAD");
  const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: "a file where the modules directory goes\n", encoding: "utf8" }).stdout.trim();
  sh("update-index", "--add", "--cacheinfo", `100644,${blob},src/hooks/node_modules`);
  const commit = sh("commit-tree", sh("write-tree"), "-p", "HEAD", "-m", "tracks node_modules");
  const refused = run(dir, ["--before-ref", commit, "--after-ref", commit]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /^write-guard-scorecard: /);
  assert.doesNotMatch(refused.stderr, /\n\s+at /, "an unexpected exception reached the user as a stack trace");
  assert.deepEqual(refused.files, []);
  assert.deepEqual(refused.leftovers, []);
});

console.log(failed === 0 ? "\nAll measured guard scorecard measure checks passed" : `\n${failed} measured guard scorecard measure check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
