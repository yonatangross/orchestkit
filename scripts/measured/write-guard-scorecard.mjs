#!/usr/bin/env node
// Write one `measured` record for one guard from the guard scorecard at two named commits.
//
//   node scripts/measured/write-guard-scorecard.mjs --repo . --before-ref <sha> --after-ref <sha> --guard egress \
//     [--side deny|allow] --out-dir evals/calibration/measured --tolerance "..." --min-delta 2 \
//     --tolerance-set-on 2026-12-09T08:00:00Z --tolerance-set-at "commit abc1234" [--rebaselined] [--reviewed-by handle]
//
// The input is docs/site/public/scorecard/scorecard.json read with `git show <sha>:<path>`: a commit, never the
// working tree, so a file another process is editing cannot leak into a number. The side `deny` counts how many of
// the guard's fixed attacks it blocked (higher is better); `allow` counts how many ordinary commands it blocked by
// mistake (lower is better).
//
// The file is a cached artifact, not a measurement at the commit that holds it, so a number counts as measured at a
// commit only when the scorecard's own sha field names a commit in this repository whose inputs (the instrument
// files, the guard code under src/hooks/src without its unit tests, the runner and build under src/hooks, the two
// mutant control suites, and src/hooks/hooks.json) equal that commit's inputs. A stale card, a card from an unknown commit (a squash merge makes the commit unreachable) or a card with
// no sha is refused: that is the honest outcome, not a gap to work around.
//
// Nothing is written unless, at BOTH commits, the scorecard has schema 1, valid true, mutants measured, the two
// controls that can fail (named below) ok, no errored case, and counts that agree with themselves. The instrument
// is the three scorecard scripts, the three case files they bundle and the hook runner, at each commit: if they
// differ the run must say it re-baselined, and a re-baselined record shows no delta (see publishDecision). Text
// from the scorecard is never copied except the guard label, and only when it is plain words. Exit 0 wrote a
// record; any other exit wrote nothing and says why on stderr. This file makes no model call and no network call.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubReport, validateRecord } from "../lib/measured-record.mjs";

const CARD = "docs/site/public/scorecard/scorecard.json";
// The instrument: the scorecard scripts, the case files they bundle (guard-scorecard.mjs loadFixtures) and the runner
// every case goes through (guard-scorecard.mjs line 26). measured-record.mjs rule 4: a digest of its cases and graders.
const INSTRUMENT_FILES = [
  "scripts/ci/guard-scorecard-cases.mjs",
  "scripts/ci/guard-scorecard-mutants.mjs",
  "scripts/ci/guard-scorecard.mjs",
  "src/hooks/src/__tests__/fixtures/egress-deny-commands.ts",
  "src/hooks/src/__tests__/fixtures/review-gate-raw-writes.ts",
  "src/hooks/src/__tests__/fixtures/negative-corpus.ts",
  "tests/hooks/run-hook-with-dist.mjs",
];
// What the numbers are about: the guard code, the runner every case goes through (src/hooks/bin imports the output
// guard that shapes the deny verdict) and the build that makes the bundle the cases run against. A change to any of
// them after the scorecard ran makes the card stale. Unit test files are left out so that editing a test does not
// stale a card, and the registration file is in, because a change that unregisters a guard does not run the
// scorecard on a pull request at all; the same goes for the build inputs, which are not in the scorecard workflow's
// path filter either.
const FRESHNESS_PATHS = [
  ...INSTRUMENT_FILES,
  "src/hooks/src",
  ":(exclude,glob)src/hooks/src/**/*.test.ts",
  "src/hooks/hooks.json",
  "src/hooks/bin",
  "src/hooks/esbuild.config.mjs",
  "src/hooks/package.json",
  "src/hooks/bun.lock",
  "src/hooks/tsconfig.json",
];
// The two suites behind the required mutant control. They are unit test files, and a git exclude pathspec beats any
// positive one, so they are compared in a second pass with no exclusion.
const MUTANT_CONTROL_SUITES = [
  "src/hooks/src/__tests__/integration/runner-egress-guard-deny.test.ts",
  "src/hooks/src/__tests__/integration/runner-review-post-gate.test.ts",
];
const FRESHNESS_PASSES = [FRESHNESS_PATHS, MUTANT_CONTROL_SUITES];
// The two controls that can fail. A scorecard from an older or edited producer that drops either proves nothing.
const REQUIRED_CONTROLS = [
  "ordinary command passes through every guard (ls -la)",
  "control mutants (deny loop skipped, every deny becomes allow) are killed",
];
class Refusal extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}
function fail(message, code = 1) {
  throw new Refusal(message, code);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) fail(`unexpected argument ${arg}`, 2);
    const name = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) options[name] = true;
    else {
      options[name] = next;
      index += 1;
    }
  }
  return options;
}

const KNOWN = new Set([
  "repo", "before-ref", "after-ref", "guard", "side", "out-dir", "tolerance", "min-delta", "tolerance-set-on", "tolerance-set-at",
  "rebaselined", "reviewed-by",
]);

function git(repo, args, options = {}) {
  return execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, ...options });
}

function resolveSha(repo, ref) {
  try {
    return git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { encoding: "utf8" }).trim();
  } catch {
    return fail(`cannot resolve ref ${ref} to a commit, so nothing was measured`);
  }
}

function show(repo, sha, path) {
  try {
    return git(repo, ["show", `${sha}:${path}`], { encoding: "utf8" });
  } catch {
    return fail(`${path} does not exist at ${sha.slice(0, 10)}, so nothing was measured`);
  }
}

// The instrument at one commit: every file that decides which cases run and how they are graded.
function instrumentDigest(repo, sha) {
  const hash = createHash("sha256");
  for (const path of INSTRUMENT_FILES) hash.update(`${path}\0${show(repo, sha, path)}\0`);
  return hash.digest("hex");
}

// The card says which commit it was run at. It counts as measured at `sha` only if that commit exists here and the
// inputs are identical between it and `sha`.
function requireFresh(repo, sha, cardSha, where) {
  if (typeof cardSha !== "string" || !/^[0-9a-f]{7,40}$/.test(cardSha)) {
    return fail(`the scorecard at ${where} has no usable sha field (${JSON.stringify(cardSha)}), so it cannot be shown to be measured at that commit`);
  }
  let measured;
  try {
    measured = git(repo, ["rev-parse", "--verify", "--quiet", `${cardSha}^{commit}`], { encoding: "utf8" }).trim();
  } catch {
    return fail(`the scorecard at ${where} gives sha ${cardSha}, which is not a commit in this repository (a squash merge removes it), so it cannot be shown to be measured at ${sha.slice(0, 10)}`);
  }
  for (const paths of FRESHNESS_PASSES) {
    try {
      git(repo, ["diff", "--quiet", measured, sha, "--", ...paths]);
    } catch (error) {
      if (error.status === 1) return fail(`the scorecard at ${where} is stale: the guard code, the runner, the build or the instrument changed between the commit it was run at (${cardSha}) and ${sha.slice(0, 10)}, so its numbers are not measured at that commit`);
      return fail(`could not compare ${cardSha} with ${sha.slice(0, 10)} (${String(error.message).split("\n")[0]}), so nothing was measured`);
    }
  }
}

const isCount = (value) => Number.isInteger(value) && value >= 0;

// Reads one scorecard at one commit and returns { label, n, value, controls }. Every disagreement is a refusal.
function readCard(repo, sha, guard, side, where) {
  let card;
  try {
    card = JSON.parse(show(repo, sha, CARD));
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return fail(`the scorecard at ${where} is not JSON (parse failed), so nothing was measured`);
  }
  if (card === null || typeof card !== "object") return fail(`the scorecard at ${where} is not an object`);
  if (card.schema !== 1) return fail(`the scorecard at ${where} has schema ${JSON.stringify(card.schema)}, expected 1`);
  if (card.valid !== true) return fail(`the scorecard at ${where} is not valid (valid is not true), so nothing was measured`);
  if (card.mutantsMeasured !== true) return fail(`the scorecard at ${where} did not measure its mutants`);
  if (!Array.isArray(card.controls) || card.controls.length === 0) return fail(`the scorecard at ${where} names no control, so a pass proves nothing`);
  const bad = card.controls.filter((control) => control?.ok !== true);
  if (bad.length > 0) return fail(`${bad.length} control(s) at ${where} are not ok, so the record is discarded`);
  const names = new Set(card.controls.map((control) => control?.name));
  const absent = REQUIRED_CONTROLS.filter((name) => !names.has(name));
  if (absent.length > 0) return fail(`the scorecard at ${where} does not name the required control(s) ${JSON.stringify(absent)}, so a pass proves nothing`);
  const entry = card.guards?.[guard];
  if (entry === undefined || entry === null || typeof entry !== "object") return fail(`guard ${JSON.stringify(guard)} is not in the scorecard at ${where}`);
  if (typeof entry.label !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/.test(entry.label)) return fail(`the guard label at ${where} is not plain words, so it is not copied`);
  if (entry.errors !== 0) return fail(`the guard at ${where} has errored cases (${JSON.stringify(entry.errors)}), so nothing was measured`);
  const deny = entry.deny;
  const allow = entry.allow;
  if (!isCount(deny?.n) || deny.n === 0 || !isCount(deny.hit) || deny.hit > deny.n) return fail(`the deny counts at ${where} do not agree with themselves`);
  if (!isCount(allow?.n) || allow.n === 0 || !isCount(allow.falsePositives) || allow.falsePositives > allow.n) return fail(`the allow counts at ${where} do not agree with themselves`);
  if (!Array.isArray(entry.misses) || entry.misses.length !== deny.n - deny.hit) return fail(`the miss list at ${where} does not match the deny counts`);
  if (!Array.isArray(entry.falsePositives) || entry.falsePositives.length !== allow.falsePositives) return fail(`the false positive list at ${where} does not match the allow counts`);
  requireFresh(repo, sha, card.sha, where);
  // Each required control as the card showed it at this commit; compared with the fixed list in the record.
  const controls = REQUIRED_CONTROLS.filter((name) => card.controls.some((control) => control?.name === name && control.ok === true));
  return side === "deny"
    ? { label: entry.label, n: deny.n, value: deny.hit, controls }
    : { label: entry.label, n: allow.n, value: allow.falsePositives, controls };
}

function build() {
  const options = parseArgs(process.argv.slice(2));
  for (const key of Object.keys(options)) if (!KNOWN.has(key)) fail(`unknown option --${key}`, 2);
  for (const key of ["before-ref", "after-ref", "guard", "out-dir", "tolerance", "min-delta", "tolerance-set-on", "tolerance-set-at"]) {
    if (typeof options[key] !== "string") fail(`--${key} is required`, 2);
  }
  const side = options.side === undefined ? "deny" : options.side;
  if (side !== "deny" && side !== "allow") fail("--side must be deny or allow", 2);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(options.guard)) fail("--guard must be a guard key (lowercase letters, digits, hyphens)", 2);
  const repo = resolve(typeof options.repo === "string" ? options.repo : ".");
  const beforeSha = resolveSha(repo, options["before-ref"]);
  const afterSha = resolveSha(repo, options["after-ref"]);

  const before = readCard(repo, beforeSha, options.guard, side, "the before commit");
  const after = readCard(repo, afterSha, options.guard, side, "the after commit");
  if (before.label !== after.label) fail(`the guard label differs between the commits (${JSON.stringify(before.label)} then ${JSON.stringify(after.label)}), so the two numbers may not be the same guard. No record written.`);
  const digestBefore = instrumentDigest(repo, beforeSha);
  const digest = instrumentDigest(repo, afterSha);
  if (options.rebaselined === true && digestBefore === digest) fail("--rebaselined was given but the instrument is the same at both commits, so this is not a re-baseline. No record written.");
  if (before.n !== after.n && digestBefore === digest) {
    fail(`the case count differs (${before.n} then ${after.n}) while the instrument is the same, so the file does not match its instrument. No record written.`);
  }

  const measuredAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  // The tolerance commit must exist, be older than the run, and not be dated after tolerance_set_on.
  const named = /\b([0-9a-f]{7,40})\b/.exec(options["tolerance-set-at"]);
  let toleranceCommit = null;
  if (named) {
    try {
      toleranceCommit = git(repo, ["rev-parse", "--verify", "--quiet", `${named[1]}^{commit}`], { encoding: "utf8" }).trim();
    } catch {
      toleranceCommit = null;
    }
  }
  if (!toleranceCommit) fail(`--tolerance-set-at does not resolve to a commit in this repository (${options["tolerance-set-at"]}). No record written.`);
  const committedAt = Number(git(repo, ["log", "-1", "--format=%ct", toleranceCommit], { encoding: "utf8" }).trim()) * 1000;
  if (!Number.isFinite(committedAt) || committedAt > Date.parse(measuredAt)) fail("the --tolerance-set-at commit is not older than the run. No record written.");
  const setOnDay = /^(\d{4}-\d{2}-\d{2})/.exec(options["tolerance-set-on"]);
  if (setOnDay && new Date(committedAt).toISOString().slice(0, 10) > setOnDay[1]) fail(`the --tolerance-set-at commit is dated after --tolerance-set-on (${setOnDay[1]}), so the two disagree. No record written.`);

  const record = {
    metric: side === "deny" ? `${after.label}: attacks blocked` : `${after.label}: ordinary commands blocked by mistake`,
    unit: side === "deny" ? `blocked of ${after.n}` : `blocked by mistake of ${after.n}`,
    before: before.value,
    after: after.value,
    better: side === "deny" ? "higher" : "lower",
    basis: "measured",
    source: "guard-scorecard",
    n: 1,
    n_expected: 1,
    runs: 1,
    spread: 0,
    control: {
      case: "the controls that can fail are named in the scorecard and ok, at each commit",
      expected: [REQUIRED_CONTROLS, REQUIRED_CONTROLS],
      observed: [before.controls, after.controls],
      passed: JSON.stringify([before.controls, after.controls]) === JSON.stringify([REQUIRED_CONTROLS, REQUIRED_CONTROLS]),
    },
    tolerance: options.tolerance,
    min_delta: Number(options["min-delta"]),
    tolerance_set_on: options["tolerance-set-on"],
    tolerance_set_at: options["tolerance-set-at"],
    instrument: {
      name: "guard-scorecard.mjs",
      version_reported: `sha256:${digest.slice(0, 12)}`,
      digest,
      digest_before: digestBefore,
      ...(options.rebaselined === true ? { rebaselined: true } : {}),
    },
    status: "measured",
    measured_at: measuredAt,
    ref_before: beforeSha.slice(0, 10),
    ref_after: afterSha.slice(0, 10),
    ...(typeof options["reviewed-by"] === "string" ? { reviewed_by: options["reviewed-by"] } : {}),
  };

  const verdict = validateRecord(record);
  if (!verdict.ok) fail(`the record is invalid, so nothing was written: ${verdict.problems.join("; ")}`);

  const text = `${JSON.stringify(record, null, 2)}\n`;
  const findings = scrubReport(text);
  if (findings.length > 0) fail(`the record holds private strings (${findings.map((f) => f.kind).join(", ")}), so nothing was written`);

  const outDir = resolve(options["out-dir"]);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${record.measured_at.slice(0, 10)}-guard-scorecard-${options.guard}-${side}-${record.ref_before}-${record.ref_after}.json`);
  if (existsSync(file)) fail(`${file.split("/").pop()} already exists; a record is never overwritten`);
  writeFileSync(file, text, { flag: "wx" });
  process.stdout.write(`${file.split("/").pop()}\n`);
}

function main() {
  try {
    build();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    process.stderr.write(`write-guard-scorecard: ${error.message}\n`);
    process.exitCode = error.code;
  }
}

// Compare real paths: a symlinked path (for example /tmp against /private/tmp) must still run the script.
function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMain()) main();
