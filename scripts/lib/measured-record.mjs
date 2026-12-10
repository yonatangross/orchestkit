// A `measured` record is one before and after number on a release-note entry, with the evidence that makes it
// believable. This module has three jobs and no side effects:
//   validateRecord(record)            -> { ok, problems }   is the record well formed and honest
//   publishDecision(record, options)  -> { show, reason }   may a person see the delta
//   scrubReport(text)                 -> findings           private strings that must not enter a public repo
//
//   checkRecordDirectory(dir)         -> { files, problems }   every record file in a folder, validated and scrubbed
//
// The schema in prose lives in evals/calibration/measured/README.md. Tests: tests/ci/test-measured-record.mjs.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCES = ["router-eval", "token-overhead", "guard-scorecard"];
const STATUSES = ["measured", "not_measured", "unknown"];
const BASES = ["measured", "construction"];
const DIRECTIONS = ["higher", "lower"];

const KEYS = new Set([
  "metric", "unit", "before", "after", "better", "basis", "source", "n", "n_expected", "runs", "spread",
  "control", "tolerance", "min_delta", "tolerance_set_on", "tolerance_set_at", "instrument", "status",
  "measured_at", "ref_before", "ref_after", "reviewed_by",
]);
const INSTRUMENT_KEYS = new Set(["name", "version_reported", "digest", "digest_before", "rebaselined"]);
const CONTROL_KEYS = new Set(["case", "expected", "observed", "passed"]);

const SHA = /^[0-9a-f]{7,40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
// A full ISO date and time, so "the tolerance came first" can be compared even within one day.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const isCount = (value) => Number.isInteger(value) && value >= 0;

// Gap-to-Lauren numbers are internal only (operator decision). No key at any depth may name them, and no
// string value may carry the wording (the shape is closed, so free text is the real way in).
const GAP_WORDING = /\blauren\b|\bgap[\s_-]*(?:to|min|max|trend)\b/i;
function findGapKeys(value, path, found) {
  if (typeof value === "string") {
    if (GAP_WORDING.test(value)) found.push(path || "(value)");
    return;
  }
  if (!isObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const here = path ? `${path}.${key}` : key;
    if (/gap|lauren/i.test(key)) found.push(here);
    findGapKeys(child, here, found);
  }
}

export function validateRecord(record) {
  const problems = [];
  if (!isObject(record)) return { ok: false, problems: ["record must be an object"] };

  for (const key of Object.keys(record)) {
    if (!KEYS.has(key)) problems.push(`unknown key ${key}`);
  }
  const gapKeys = [];
  findGapKeys(record, "", gapKeys);
  for (const key of gapKeys) problems.push(`gap wording at ${key} must not appear in a record (gap numbers are internal)`);

  if (!isText(record.metric)) problems.push("metric must be a non-empty string");
  if (!isText(record.unit)) problems.push("unit must be a non-empty string");
  if (!DIRECTIONS.includes(record.better)) problems.push(`better must be one of ${DIRECTIONS.join(", ")}`);
  if (!SOURCES.includes(record.source)) problems.push(`source must be one of ${SOURCES.join(", ")}`);
  if (!BASES.includes(record.basis)) problems.push(`basis must be one of ${BASES.join(", ")}`);
  if (!STATUSES.includes(record.status)) problems.push(`status must be one of ${STATUSES.join(", ")}`);

  const measured = record.status === "measured";

  // Rule 1: the population. n of 0 is a failed measurement, never a pass.
  if (!isCount(record.n) || !isCount(record.n_expected)) {
    problems.push("n and n_expected must be whole numbers");
  } else if (measured) {
    if (record.n === 0) problems.push("n must be above 0 for a measured record");
    else if (record.n !== record.n_expected) problems.push(`n (${record.n}) must equal n_expected (${record.n_expected})`);
  }
  if (!isCount(record.runs)) problems.push("runs must be a whole number");

  // Rule 2: null is its own state, never 0.
  if (measured) {
    if (!Number.isFinite(record.before) || !Number.isFinite(record.after)) {
      problems.push("before and after must be numbers when status is measured");
    }
  } else if (STATUSES.includes(record.status) && (record.before !== null || record.after !== null)) {
    problems.push(`before and after must be null when status is ${record.status}`);
  }

  // Rule 3: a control that must differ is mandatory, and a failed control discards the record.
  if (measured) {
    if (!isObject(record.control)) {
      problems.push("control is required for a measured record");
    } else {
      for (const key of Object.keys(record.control)) {
        if (!CONTROL_KEYS.has(key)) problems.push(`unknown key control.${key}`);
      }
      if (typeof record.control.passed !== "boolean") problems.push("control.passed must be true or false");
      else {
        const agrees = JSON.stringify(record.control.expected) === JSON.stringify(record.control.observed);
        if (record.control.passed !== agrees) problems.push("control passed disagrees with expected and observed");
        if (record.control.passed === false) problems.push("control did not pass, so the record is discarded");
      }
    }
  }

  // Rule 4: the instrument is named with its version and a digest of its cases and graders.
  if (!isObject(record.instrument)) {
    problems.push("instrument is required");
  } else {
    const instrument = record.instrument;
    for (const key of Object.keys(instrument)) {
      if (!INSTRUMENT_KEYS.has(key)) problems.push(`unknown key instrument.${key}`);
    }
    if (!isText(instrument.name)) problems.push("instrument.name must be a non-empty string");
    if (!isText(instrument.version_reported)) problems.push("instrument.version_reported must be a non-empty string");
    if (!DIGEST.test(String(instrument.digest ?? ""))) problems.push("instrument.digest must be a 64 character hex string");
    if (record.basis === "measured" && instrument.digest_before === undefined) {
      problems.push("instrument.digest_before is required when basis is measured (the before number needs the instrument that read it)");
    }
    if (instrument.digest_before !== undefined) {
      if (!DIGEST.test(String(instrument.digest_before))) {
        problems.push("instrument.digest_before must be a 64 character hex string");
      } else if (instrument.digest_before !== instrument.digest && instrument.rebaselined !== true) {
        problems.push("instrument digests differ and the record does not say it re-baselined");
      }
    }
  }

  // Rule 5: the tolerance was written before the run.
  const isoShaped = (value) => ISO_TIME.test(String(value ?? ""));
  // Date.parse rolls 2026-02-31 over to March, so the calendar day is checked on its own.
  const calendarDay = (value) => {
    const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(value) ?? [];
    const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    return probe.getUTCFullYear() === Number(year) && probe.getUTCMonth() === Number(month) - 1 && probe.getUTCDate() === Number(day);
  };
  const realDate = (value) => isoShaped(value) && !Number.isNaN(Date.parse(value)) && calendarDay(value);
  for (const key of ["tolerance_set_on", "measured_at"]) {
    if (!isoShaped(record[key])) problems.push(`${key} must be an ISO date and time`);
    else if (!realDate(record[key])) problems.push(`${key} must be a real date`);
  }
  if (realDate(record.tolerance_set_on) && realDate(record.measured_at)
      && !(Date.parse(record.tolerance_set_on) < Date.parse(record.measured_at))) {
    problems.push("tolerance_set_on must be earlier than measured_at");
  }
  if (!isText(record.tolerance)) problems.push("tolerance must be a non-empty string");
  if (typeof record.min_delta !== "number" || !(record.min_delta >= 0)) problems.push("min_delta must be a number of 0 or more");
  if (!/\b[0-9a-f]{7,40}\b/.test(String(record.tolerance_set_at ?? ""))) problems.push("tolerance_set_at must name a commit sha (for example \"commit 36eed928d5\")");

  // Rule 6: the spread of the runs is recorded, so a delta inside it can be held back.
  if (typeof record.spread !== "number" || !(record.spread >= 0)) problems.push("spread must be a number of 0 or more");

  // Rule 7: a before number comes from a named tree, unless it holds by construction.
  if (record.basis === "measured" && !SHA.test(String(record.ref_before ?? ""))) {
    problems.push("ref_before is required unless basis is construction, and must be a hex commit sha");
  }
  if (record.ref_before !== undefined && !SHA.test(String(record.ref_before))) {
    problems.push("ref_before must be a hex commit sha");
  }

  // Rule 8: the after value names the ref that shipped, a sha and not a branch name.
  if (!SHA.test(String(record.ref_after ?? ""))) problems.push("ref_after must be a hex commit sha");

  if (record.reviewed_by !== undefined && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(String(record.reviewed_by))) problems.push("reviewed_by must be a handle (letters, digits and hyphens, no spaces)");

  return { ok: problems.length === 0, problems };
}

// The publish rule, in one line: show a delta only when status is measured, n equals n_expected, the control
// passed, the digests match and the change beats both the tolerance and the spread. `release` is "major",
// "minor" or "patch"; a major or minor release also needs a named reviewer.
export function publishDecision(record, options) {
  // The review gate fails closed: a caller that forgets or misspells the release shows nothing.
  const release = options?.release;
  if (!["major", "minor", "patch"].includes(release)) {
    return { show: false, reason: "release must be major, minor or patch (got " + JSON.stringify(release) + ")" };
  }
  const verdict = validateRecord(record);
  if (!verdict.ok) return { show: false, reason: `invalid: ${verdict.problems[0]}` };
  if (record.status !== "measured") {
    // not_measured and unknown are valid states that show no delta.
    return { show: false, reason: `status is ${record.status}, so no delta is shown` };
  }

  // Design rule: a delta is shown only when ONE instrument read both sides. A re-baselined record (the digest of
  // the instrument at the before ref differs from the one at the after ref) is a new baseline, never a delta.
  if (record.instrument?.digest_before !== undefined && record.instrument.digest_before !== record.instrument.digest) {
    return { show: false, reason: "instrument digests differ (re-baselined), so this run is a new baseline and shows no delta" };
  }

  const delta = Math.abs(record.after - record.before);
  if (delta < record.min_delta) {
    return { show: false, reason: `delta ${delta} is under the tolerance (${record.min_delta})` };
  }
  if (delta <= record.spread) {
    return { show: false, reason: `delta ${delta} is inside the spread (${record.spread})` };
  }
  if ((release === "major" || release === "minor") && !isText(record.reviewed_by)) {
    return { show: false, reason: "reviewed_by is missing for a major or minor release" };
  }
  const improved = record.better === "higher" ? record.after > record.before : record.after < record.before;
  return { show: true, reason: improved ? "measured" : "measured, regressed" };
}

// Strings that must not enter a public repo. Each finding has a kind, the matched text, and the line (1 based).
const SCRUB_RULES = [
  { kind: "home-path", pattern: /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s"'/\\]+|(?:^|[\s"'(=])~\/[^\s"')]+/g },
  { kind: "temp-path", pattern: /\/(?:private\/tmp|tmp|var\/folders|var\/tmp)\/[^\s"')]*/g },
  { kind: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g },
  { kind: "local-host", pattern: /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:localhost|local|internal|lan|ts\.net)\b/g },
  { kind: "private-address", pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g },
  { kind: "uuid", pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
  { kind: "token", pattern: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g },
  { kind: "account-id", pattern: /(?<![0-9A-Za-z_-])(?:[0-9a-f]{32}|\d{12})(?![0-9A-Za-z_-])/g },
  { kind: "ticket-id", pattern: /\b[A-Za-z][\w.-]*#\d+\b|\b(?!(?:SHA|UTF|ISO|AES|RSA|MD|CRC|CVE|TLS|IPV|HTTP)-)[A-Z]{2,10}-\d+\b/g },
];

export function scrubReport(text) {
  const findings = [];
  const lines = String(text).split("\n");
  lines.forEach((line, index) => {
    for (const { kind, pattern } of SCRUB_RULES) {
      for (const match of line.matchAll(pattern)) {
        findings.push({ kind, match: match[0], line: index + 1 });
      }
    }
  });
  return findings;
}

// Every record file in a folder (JSON only; a README or other file is ignored) must validate and scrub clean.
// Returns { files, problems: [{ file, problem }] }. A file that is not valid JSON is a problem, never skipped.
export function checkRecordDirectory(dir) {
  const names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  const problems = [];
  for (const name of names) {
    let text;
    let parsed;
    try {
      text = readFileSync(join(dir, name), "utf8");
      parsed = JSON.parse(text);
    } catch (error) {
      problems.push({ file: name, problem: `not readable JSON: ${error.message}` });
      continue;
    }
    for (const problem of validateRecord(parsed).problems) problems.push({ file: name, problem });
    for (const finding of scrubReport(text)) problems.push({ file: name, problem: `private string (${finding.kind}) at line ${finding.line}` });
  }
  return { files: names.length, problems };
}
