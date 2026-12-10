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
// Nothing is written unless, at BOTH commits, the scorecard has schema 1, valid true, mutants measured, at least
// one control and every control ok, no errored case, and counts that agree with themselves. The instrument is the
// three scorecard scripts at each commit: if they differ the run must say it re-baselined, and a re-baselined
// record shows no delta (see publishDecision). Text from the scorecard is never copied except the guard label,
// and only when it is plain words. Exit 0 wrote a record; any other exit wrote nothing and says why on stderr.
// This file makes no model call and no network call.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubReport, validateRecord } from "../lib/measured-record.mjs";

const CARD = "docs/site/public/scorecard/scorecard.json";
const SCRIPTS = ["scripts/ci/guard-scorecard-cases.mjs", "scripts/ci/guard-scorecard-mutants.mjs", "scripts/ci/guard-scorecard.mjs"];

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

// The instrument: the three scorecard scripts at one commit.
function instrumentDigest(repo, sha) {
  const hash = createHash("sha256");
  for (const path of SCRIPTS) hash.update(`${path}\0${show(repo, sha, path)}\0`);
  return hash.digest("hex");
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
  return side === "deny"
    ? { label: entry.label, n: deny.n, value: deny.hit, controls: card.controls.length }
    : { label: entry.label, n: allow.n, value: allow.falsePositives, controls: card.controls.length };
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
  const digestBefore = instrumentDigest(repo, beforeSha);
  const digest = instrumentDigest(repo, afterSha);
  if (before.n !== after.n && digestBefore === digest) {
    fail(`the case count differs (${before.n} then ${after.n}) while the scorecard scripts are the same, so the file does not match its instrument. No record written.`);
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
      case: "every control the scorecard names is ok, at each commit",
      expected: [before.controls, after.controls],
      observed: [before.controls, after.controls],
      passed: true,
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
