#!/usr/bin/env node
// Write one `measured` record for the skill listing size between two git refs.
//
//   node scripts/measured/write-token-overhead.mjs --repo . --before-ref origin/main --after-ref HEAD \
//     --out-dir evals/calibration/measured --tolerance "..." --min-delta 20 \
//     --tolerance-set-on 2026-12-09T08:00:00Z --tolerance-set-at "commit abc1234" [--rebaselined]
//
// The metric is what tests/performance/skill-listing-measure.py reports as TOTAL: the name, description and
// when_to_use of every model-facing skill, in UTF-8 bytes. Each ref is exported with `git archive` into a
// scratch directory and measured there, so the number comes from a commit and never from a tree another
// process is editing. The control is the planted must-fail case: a 300 byte description must be counted as
// over the 260 byte cap by the same measurer. A measurer that cannot see it is refused.
//
// Nothing is written unless the record passes validateRecord and the scrub. Exit 0 wrote a record; any other
// exit wrote nothing and says why on stderr. This file makes no model call and no network call.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubReport, validateRecord } from "../lib/measured-record.mjs";

const MEASURER = "tests/performance/skill-listing-measure.py";
const CAP = 260;
const CONTROL_CASE = "a 300 byte description must be counted as over the 260 byte cap";

// A refusal is thrown, not exited, so main can clean up its scratch directories before the process ends.
class Refusal extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}
function fail(message, code = 1) {
  throw new Refusal(message, code);
}
const scratchDirs = [];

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
  "repo", "before-ref", "after-ref", "out-dir", "tolerance", "min-delta", "tolerance-set-on", "tolerance-set-at",
  "rebaselined", "reviewed-by", "metric",
]);

function git(repo, args, options = {}) {
  return execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, ...options });
}

function resolveSha(repo, ref) {
  try {
    return git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { encoding: "utf8" }).trim();
  } catch {
    return fail(`cannot resolve ref ${ref} to a commit, so nothing was measured`);
  }
}

// Export the two paths we need from a commit into a fresh scratch directory.
function exportRef(repo, sha) {
  const dir = mkdtempSync(join(tmpdir(), "ork-token-measure-"));
  scratchDirs.push(dir);
  try {
    const tar = git(repo, ["archive", "--format=tar", sha, "src/skills", MEASURER]);
    execFileSync("tar", ["-x", "-C", dir], { input: tar, stdio: ["pipe", "ignore", "pipe"] });
  } catch (error) {
    return fail(`cannot export ${sha.slice(0, 10)}: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`);
  }
  return dir;
}

function listSkillFiles(dir) {
  const out = execFileSync("find", [join(dir, "src/skills"), "-mindepth", "2", "-maxdepth", "2", "-name", "SKILL.md"], { encoding: "utf8" });
  return out.split("\n").filter(Boolean).sort();
}

// Runs the measurer and returns { total, over }. A measurer that fails or prints no TOTAL line is an error.
function measure(dir, files) {
  let output;
  try {
    output = execFileSync("python3", [join(dir, MEASURER), "--cap", String(CAP), ...files], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    return fail(`the measurer could not run: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`);
  }
  const line = output.split("\n").find((row) => row.startsWith("TOTAL "));
  const parts = line ? line.split(/\s+/) : [];
  const total = Number(parts[1]);
  const over = Number(parts[2]);
  if (!Number.isInteger(total) || !Number.isInteger(over)) return fail("the measurer printed no TOTAL line, so nothing was measured");
  return { total, over };
}

// The control: one skill whose description is 300 bytes must be reported as over the cap.
function runControl(dir) {
  const planted = join(dir, "planted", "src", "skills", "planted");
  mkdirSync(planted, { recursive: true });
  const file = join(planted, "SKILL.md");
  writeFileSync(file, `---\nname: planted\ndescription: "${"p".repeat(300)}"\n---\n`);
  return measure(dir, [file]).over;
}

function digestOf(dir) {
  return createHash("sha256").update(readFileSync(join(dir, MEASURER))).digest("hex");
}

function build() {
  const options = parseArgs(process.argv.slice(2));
  for (const key of Object.keys(options)) if (!KNOWN.has(key)) fail(`unknown option --${key}`, 2);
  for (const key of ["before-ref", "after-ref", "out-dir", "tolerance", "min-delta", "tolerance-set-on", "tolerance-set-at"]) {
    if (typeof options[key] !== "string") fail(`--${key} is required`, 2);
  }
  const repo = resolve(typeof options.repo === "string" ? options.repo : ".");
  const beforeSha = resolveSha(repo, options["before-ref"]);
  const afterSha = resolveSha(repo, options["after-ref"]);

  const beforeDir = exportRef(repo, beforeSha);
  const afterDir = exportRef(repo, afterSha);
  const before = measure(beforeDir, listSkillFiles(beforeDir));
  const after = measure(afterDir, listSkillFiles(afterDir));
  // The control runs on the measurer at BOTH refs: a before measurer that cannot see the planted fault would
  // publish a drop it invented, and that is exactly the case where --rebaselined lets the two measurers differ.
  const controlBefore = runControl(beforeDir);
  const controlAfter = runControl(afterDir);
  if (controlBefore !== 1) fail(`control failed on the before measurer: it counted ${controlBefore} over-cap skills in the planted case, expected 1. No record written.`);
  if (controlAfter !== 1) fail(`control failed on the after measurer: it counted ${controlAfter} over-cap skills in the planted case, expected 1. No record written.`);
  const digestBefore = digestOf(beforeDir);
  const digest = digestOf(afterDir);

  const measuredAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  // The tolerance commit must exist and be older than the run: rule 5 is checked here, not only claimed.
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
  // The two fields must agree: a commit made on a later day than --tolerance-set-on cannot be where it was set.
  const setOnDay = /^(\d{4}-\d{2}-\d{2})/.exec(options["tolerance-set-on"]);
  if (setOnDay && new Date(committedAt).toISOString().slice(0, 10) > setOnDay[1]) fail(`the --tolerance-set-at commit is dated after --tolerance-set-on (${setOnDay[1]}), so the two disagree. No record written.`);

  const record = {
    metric: typeof options.metric === "string" ? options.metric : "skill listing size",
    unit: "bytes",
    before: before.total,
    after: after.total,
    better: "lower",
    basis: "measured",
    source: "token-overhead",
    n: 1,
    n_expected: 1,
    runs: 1,
    spread: 0,
    control: { case: `${CONTROL_CASE}, by the measurer at each ref`, expected: [1, 1], observed: [controlBefore, controlAfter], passed: controlBefore === 1 && controlAfter === 1 },
    tolerance: options.tolerance,
    min_delta: Number(options["min-delta"]),
    tolerance_set_on: options["tolerance-set-on"],
    tolerance_set_at: options["tolerance-set-at"],
    instrument: {
      name: "skill-listing-measure.py",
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
  const file = join(outDir, `${record.measured_at.slice(0, 10)}-token-overhead-${record.ref_before}-${record.ref_after}.json`);
  if (existsSync(file)) fail(`${file.split("/").pop()} already exists; a record is never overwritten`);
  writeFileSync(file, text, { flag: "wx" });
  process.stdout.write(`${file.split("/").pop()}\n`);
}

function main() {
  try {
    build();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    process.stderr.write(`write-token-overhead: ${error.message}\n`);
    process.exitCode = error.code;
  } finally {
    for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
