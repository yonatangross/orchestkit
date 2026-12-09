// A `measured` record is one before and after number on a release-note entry, with the evidence that makes it
// believable. This module has three jobs and no side effects:
//   validateRecord(record)            -> { ok, problems }   is the record well formed and honest
//   publishDecision(record, options)  -> { show, reason }   may a person see the delta
//   scrubReport(text)                 -> findings           private strings that must not enter a public repo
//
// The schema in prose lives in evals/calibration/measured/README.md. Tests: tests/ci/test-measured-record.mjs.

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

// Gap-to-Lauren numbers are internal only (operator decision). No key at any depth may name them.
function findGapKeys(value, path, found) {
  if (!isObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (/gap|lauren/i.test(key)) found.push(path ? `${path}.${key}` : key);
    findGapKeys(child, path ? `${path}.${key}` : key, found);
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
  for (const key of gapKeys) problems.push(`gap field ${key} must not appear in a record (gap numbers are internal)`);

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
    if (typeof record.before !== "number" || typeof record.after !== "number") {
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
    if (instrument.digest_before !== undefined) {
      if (!DIGEST.test(String(instrument.digest_before))) {
        problems.push("instrument.digest_before must be a 64 character hex string");
      } else if (instrument.digest_before !== instrument.digest && instrument.rebaselined !== true) {
        problems.push("instrument digests differ and the record does not say it re-baselined");
      }
    }
  }

  // Rule 5: the tolerance was written before the run.
  if (!ISO_TIME.test(String(record.tolerance_set_on ?? ""))) {
    problems.push("tolerance_set_on must be an ISO date and time");
  }
  if (!ISO_TIME.test(String(record.measured_at ?? ""))) {
    problems.push("measured_at must be an ISO date and time");
  }
  if (ISO_TIME.test(String(record.tolerance_set_on ?? "")) && ISO_TIME.test(String(record.measured_at ?? ""))
      && !(Date.parse(record.tolerance_set_on) < Date.parse(record.measured_at))) {
    problems.push("tolerance_set_on must be earlier than measured_at");
  }
  if (!isText(record.tolerance)) problems.push("tolerance must be a non-empty string");
  if (typeof record.min_delta !== "number" || !(record.min_delta >= 0)) problems.push("min_delta must be a number of 0 or more");
  if (!isText(record.tolerance_set_at)) problems.push("tolerance_set_at must name the commit that holds the tolerance");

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

  if (record.reviewed_by !== undefined && !isText(record.reviewed_by)) problems.push("reviewed_by must be a non-empty string");

  return { ok: problems.length === 0, problems };
}

// The publish rule, in one line: show a delta only when status is measured, n equals n_expected, the control
// passed, the digests match and the change beats both the tolerance and the spread. `release` is "major",
// "minor" or "patch"; a major or minor release also needs a named reviewer.
export function publishDecision(record, options = {}) {
  const verdict = validateRecord(record);
  if (isObject(record) && record.status !== "measured" && STATUSES.includes(record.status)) {
    // not_measured and unknown are valid states that show no delta.
    return { show: false, reason: `status is ${record.status}, so no delta is shown` };
  }
  if (!verdict.ok) return { show: false, reason: `invalid: ${verdict.problems[0]}` };

  const delta = Math.abs(record.after - record.before);
  if (delta < record.min_delta) {
    return { show: false, reason: `delta ${delta} is under the tolerance (${record.min_delta})` };
  }
  if (delta <= record.spread) {
    return { show: false, reason: `delta ${delta} is inside the spread (${record.spread})` };
  }
  if ((options.release === "major" || options.release === "minor") && !isText(record.reviewed_by)) {
    return { show: false, reason: "reviewed_by is missing for a major or minor release" };
  }
  return { show: true, reason: "measured" };
}

// Strings that must not enter a public repo. Each finding has a kind, the matched text, and the line (1 based).
const SCRUB_RULES = [
  { kind: "home-path", pattern: /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s"'/\\]+/g },
  { kind: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g },
  { kind: "local-host", pattern: /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:localhost|local|internal|lan|ts\.net)\b/g },
  { kind: "private-address", pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g },
  { kind: "uuid", pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
  { kind: "token", pattern: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g },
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
