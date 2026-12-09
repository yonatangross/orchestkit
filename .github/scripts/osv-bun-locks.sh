#!/usr/bin/env bash
# OSV scan of every tracked bun.lock (Bun move, step 2: the audit gate reads bun.lock before any
# package-lock.json goes away).
#
# Why a script of its own and not a new branch in audit-whole-tree.sh: that script is built on
# `npm audit --package-lock-only`, which reads package-lock.json and nothing else. A tree that
# moves to bun.lock would leave it, and Dependabot and the GitHub dependency graph do not read
# bun.lock either. This script runs beside the npm gate, in the same jobs, with the same level
# (moderate and up), the same allowlist file and the same three exit statuses. The npm gate is
# untouched: while a tree still has a package-lock.json it is judged by both.
#
# What it scans: every tracked bun.lock, found with git, so a tree is covered the day its lock is
# added. A tracked bun.lockb (the old binary lock) is CANNOT AUDIT: osv-scanner cannot read it.
# With no bun.lock tracked the run is clean only when package-lock.json files are tracked (the npm
# gate has the tree) AND --prove-red was given AND the planted control was scanned (packages > 0) and
# came back red in the same run: a pass that scanned no real lock must still show the scanner works.
# Without --prove-red, or with a control that did not run red, it is CANNOT AUDIT. With no lockfile
# of either kind it is CANNOT AUDIT. A bun.lock or bun.lockb tracked under node_modules is CANNOT
# AUDIT too: it is never scanned and the update bot ignores that path, so it must be untracked.
#
# No narrowing: every event scans every bun.lock in full, and an advisory at or above the level
# fails wherever it is. (The npm gate defers a moderate advisory in a package a pull request does
# not touch; this scan does not, so it never checks less than that gate.)
#
# An osv-scanner.toml in the tree cannot silence a finding: the scanner is run with an empty
# --config. The one place an advisory is accepted is .claude/audit-allowlist.json, keyed by the OSV
# id (GHSA-..., or an alias such as CVE-...), with the same "until" rule as the npm entries.
#
# Usage:
#   .github/scripts/osv-bun-locks.sh [--root DIR] [--dir DIR]... [--allowlist FILE]
#                               [--level low|moderate|high|critical] [--summary-out FILE]
#                               [--prove-red] [--list]
#
# --prove-red ADDS the planted fixture (tests/security/fixtures/bun-osv-planted, lodash 4.17.20) to
#   the scan as a control that must be red. Its advisories are printed apart and never counted as
#   hits. If the scanner finds none in it, the run is CANNOT AUDIT: a scanner that cannot see a
#   known red proves nothing about the real tree. It never skips, narrows or replaces the real scan.
# --list prints the bun.lock paths this run would scan (relative to the root) and exits 0. The
#   lockfile coverage guard (.github/scripts/check-lockfile-coverage.sh) asks it, so discovery is
#   written once.
#
# Exit status (three outcomes that must never be confused):
#   0  every bun.lock was scanned and no advisory at or above the level is left
#   1  at least one advisory at or above the level is not allowlisted (a HIT)
#   2  the scan could not be completed (CANNOT AUDIT): no scanner, a scanner error after retries,
#      no usable report, zero packages in a lockfile, a bun.lockb, a lock tracked under node_modules,
#      an unreadable allowlist, no lockfile of any kind, no bun.lock without a proven control, or a
#      planted fixture that came back clean. Never a pass.
# When both happen, 2 wins, and the summary lists the hits and the errors.
#
# Summary JSON (--summary-out), the shape .github/scripts/open-audit-issue.sh reads:
#   {source, level, examined, dirs, hits, allowlisted, errors, fixture, control, npm_locks}
# examined counts the REAL tree only. fixture is always null here (the issue script reads a non-null
# fixture as a dispatched test run); control is null, or {package, examined, advisories}.
#
# Test seams: ORK_OSV_SCANNER names the scanner binary (default osv-scanner), so
# tests/ci/fault-arms/osv-bun-locks.sh can feed canned reports without the network.
# ORK_OSV_ATTEMPTS (default 3) and ORK_OSV_RETRY_SLEEP (default 5 seconds) bound the retries.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OSV="${ORK_OSV_SCANNER:-osv-scanner}"
ATTEMPTS="${ORK_OSV_ATTEMPTS:-3}"
RETRY_SLEEP="${ORK_OSV_RETRY_SLEEP:-5}"

ROOT="$REPO_ROOT"
LEVEL="${NPM_AUDIT_LEVEL:-moderate}"
ALLOWLIST=""
SUMMARY_OUT=""
DIRS=()
PROVE_RED=0
LIST_ONLY=0
FIXTURE_SRC="$REPO_ROOT/tests/security/fixtures/bun-osv-planted"
FIXTURE_LABEL="fixture (lodash 4.17.20)"
FIXTURE_PACKAGE="lodash 4.17.20"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prove-red) PROVE_RED=1; shift ;;
    --list) LIST_ONLY=1; shift ;;
    --root) ROOT="${2:?--root needs a directory}"; shift 2 ;;
    --dir) DIRS+=("${2:?--dir needs a directory}"); shift 2 ;;
    --allowlist) ALLOWLIST="${2:?--allowlist needs a file}"; shift 2 ;;
    --level) LEVEL="${2:?--level needs a severity}"; shift 2 ;;
    --summary-out) SUMMARY_OUT="${2:?--summary-out needs a file}"; shift 2 ;;
    -h|--help) sed -n '2,53p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "osv-bun-locks: unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$LEVEL" in
  low|moderate|high|critical) ;;
  *) echo "osv-bun-locks: --level must be low, moderate, high or critical, got: $LEVEL" >&2; exit 2 ;;
esac
case "$ATTEMPTS" in
  ''|*[!0-9]*|0) echo "osv-bun-locks: ORK_OSV_ATTEMPTS must be a positive number, got: $ATTEMPTS" >&2; exit 2 ;;
esac
if [[ -z "$ALLOWLIST" ]]; then
  ALLOWLIST="$ROOT/.claude/audit-allowlist.json"
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-osv-bun.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
: > "$WORK/errors.jsonl"
: > "$WORK/found.jsonl"
: > "$WORK/empty-config.toml"
EXAMINED=0          # packages in the REAL tree only; the fixture is counted apart
FIXTURE_EXAMINED=0
LOCKS=()            # absolute paths of the bun.lock files to scan
LABELS=()           # the same files, relative to the root, for output
BINARY_LOCKS=()
NPM_LOCKS=0
ZERO_REAL_OK=0      # 1 when no bun.lock is tracked and the run may pass only on a proven control

# record_error <label> <message>: one CANNOT AUDIT entry, kept for the summary.
record_error() {
  jq -cn --arg dir "$1" --arg message "$2" '{dir: $dir, message: $message}' >> "$WORK/errors.jsonl"
  echo "  ✗ $1: cannot audit: $2"
}

# ─── which lockfiles ───────────────────────────────────────────────────────
DISCOVERY_FAILED=""
if [[ "${#DIRS[@]}" -eq 0 ]]; then
  # Every tracked bun.lock, so a tree is covered the day its lock is added.
  # core.quotePath=false: git writes an accented path as "caf\303\251/..." otherwise, and the lock
  # would then be looked for under that quoted name and reported as missing.
  if git -c core.quotePath=false -C "$ROOT" ls-files -- 'bun.lock' '*/bun.lock' 'bun.lockb' '*/bun.lockb' > "$WORK/locks.txt" 2> "$WORK/git.err"; then
    while IFS= read -r lock; do
      case "$lock" in
        '') continue ;;
        node_modules/*|*/node_modules/*)
          record_error "$lock" "a lockfile is tracked under node_modules: this scan never reads that path and the update bot ignores it, so the lock would sit outside every gate. Untrack it"
          ;;
        *.lockb) BINARY_LOCKS+=("$lock") ;;
        *) LOCKS+=("$ROOT/$lock"); LABELS+=("$lock") ;;
      esac
    done < "$WORK/locks.txt"
  else
    DISCOVERY_FAILED="git could not list the tracked lockfiles in $ROOT: $(head -n 1 "$WORK/git.err")"
  fi
  if git -c core.quotePath=false -C "$ROOT" ls-files -- 'package-lock.json' '*/package-lock.json' > "$WORK/npm-locks.txt" 2> /dev/null; then
    NPM_LOCKS="$(grep -c -v -E '(^|/)node_modules/' "$WORK/npm-locks.txt" || true)"
  fi
else
  for d in "${DIRS[@]}"; do
    LOCKS+=("$d/bun.lock")
    if [[ "$d" == "$ROOT" ]]; then
      LABELS+=("bun.lock")
    else
      LABELS+=("${d#"$ROOT"/}/bun.lock")
    fi
    if [[ -f "$d/bun.lockb" ]]; then
      BINARY_LOCKS+=("${d#"$ROOT"/}/bun.lockb")
    fi
  done
fi

if [[ "$LIST_ONLY" -eq 1 ]]; then
  if [[ -n "$DISCOVERY_FAILED" ]]; then
    echo "osv-bun-locks: $DISCOVERY_FAILED" >&2
    exit 2
  fi
  for l in ${LABELS[@]+"${LABELS[@]}"}; do
    printf '%s\n' "$l"
  done
  exit 0
fi

echo "════════════════════════════════════════════════════════════════"
echo "  OSV scan of bun.lock (severity >= ${LEVEL}), ${#LOCKS[@]} lockfile(s)"
echo "════════════════════════════════════════════════════════════════"

if [[ -n "$DISCOVERY_FAILED" ]]; then
  record_error "(tree)" "$DISCOVERY_FAILED"
fi
for b in ${BINARY_LOCKS[@]+"${BINARY_LOCKS[@]}"}; do
  record_error "$b" "a binary bun.lockb is tracked; osv-scanner cannot read it. Commit the text bun.lock (bun install --save-text-lockfile) and remove the binary one"
done
if [[ "${#LOCKS[@]}" -eq 0 && -z "$DISCOVERY_FAILED" ]]; then
  if [[ "${#DIRS[@]}" -eq 0 && "$NPM_LOCKS" -gt 0 ]]; then
    if [[ "$PROVE_RED" -eq 1 ]]; then
      ZERO_REAL_OK=1
      echo "  no bun.lock is tracked; the $NPM_LOCKS tracked package-lock.json file(s) are judged by the npm audit gate."
      echo "  This run passes only if the planted control below was scanned (packages > 0) and came back red."
    else
      record_error "(tree)" "no bun.lock is tracked and --prove-red was not given, so this run scanned nothing and shows nothing about the scanner. Run it with --prove-red"
    fi
  else
    record_error "(tree)" "no bun.lock and no package-lock.json is tracked under $ROOT, nothing to examine"
  fi
fi

# ─── active allowlist (keys whose "until" is missing or in the future) ─────
TODAY="$(date -u +%Y-%m-%d)"
: > "$WORK/allow.txt"
if [[ -f "$ALLOWLIST" ]]; then
  if ! jq -r --arg today "$TODAY" '
        to_entries[]
        | select(.key | startswith("_") | not)
        | select(.value.until == null or .value.until > $today)
        | .key' "$ALLOWLIST" > "$WORK/allow.txt"; then
    record_error "(allowlist)" "$ALLOWLIST is not readable JSON, refusing to guess what it allows"
  fi
fi

# ─── the planted fixture (only with --prove-red, and only ever ADDED to the real tree) ──
FIXTURE_LOCK=""
if [[ "$PROVE_RED" -eq 1 ]]; then
  if [[ -f "$FIXTURE_SRC/bun.lock.fixture" ]]; then
    mkdir -p "$WORK/planted-fixture"
    cp "$FIXTURE_SRC/bun.lock.fixture" "$WORK/planted-fixture/bun.lock"
    FIXTURE_LOCK="$WORK/planted-fixture/bun.lock"
  else
    record_error "$FIXTURE_LABEL" "the planted fixture is missing under $FIXTURE_SRC, so the red proof cannot run"
  fi
fi

# ─── the scanner ───────────────────────────────────────────────────────────
SCANNER_OK=1
if [[ "${#LOCKS[@]}" -gt 0 || -n "$FIXTURE_LOCK" ]]; then
  if ! command -v "$OSV" > /dev/null 2>&1; then
    SCANNER_OK=0
    record_error "(scanner)" "$OSV is not installed or not on PATH (CI installs it with .github/scripts/install-osv-scanner.sh)"
  fi
fi

# run_scanner <lockfile> <report> <log>: bounded, retried. Sets SCAN_RC.
# osv-scanner exits 0 (clean), 1 (vulnerabilities), 128 (no packages found), anything else is an
# error. Only an error is retried: 0, 1 and 128 are answers.
run_scanner() {
  local lock="$1" report="$2" log="$3" attempt=1
  local -a bound=()
  if command -v timeout > /dev/null 2>&1; then
    bound=(timeout 180)
  fi
  while :; do
    rm -f "$report"
    SCAN_RC=0
    ${bound[@]+"${bound[@]}"} "$OSV" scan source --config "$WORK/empty-config.toml" \
      --lockfile "bun.lock:$lock" --format json --all-packages --output-file "$report" > "$log" 2>&1 || SCAN_RC=$?
    case "$SCAN_RC" in
      0|1|128) return 0 ;;
    esac
    if [[ "$attempt" -ge "$ATTEMPTS" ]]; then
      return 0
    fi
    echo "  … scanner exited $SCAN_RC on attempt $attempt of $ATTEMPTS, retrying in ${RETRY_SLEEP}s"
    sleep "$RETRY_SLEEP"
    attempt=$((attempt + 1))
  done
}

# ─── scan each lockfile ────────────────────────────────────────────────────
IDX=0
TOTAL="${#LOCKS[@]}"
for lock in ${LOCKS[@]+"${LOCKS[@]}"} ${FIXTURE_LOCK:+"$FIXTURE_LOCK"}; do
  IDX=$((IDX + 1))
  is_fixture=0
  if [[ "$IDX" -gt "$TOTAL" ]]; then
    label="$FIXTURE_LABEL"
    is_fixture=1
  else
    label="${LABELS[$((IDX - 1))]}"
  fi
  [[ "$SCANNER_OK" -eq 1 ]] || continue

  if [[ ! -f "$lock" ]]; then
    record_error "$label" "no bun.lock at $lock"
    continue
  fi

  report="$WORK/report.$IDX.json"
  log="$WORK/scan.$IDX.log"
  run_scanner "$lock" "$report" "$log"

  if [[ "$SCAN_RC" -eq 128 ]]; then
    record_error "$label" "the scanner found zero packages in this lockfile (exit 128), which is not a pass"
    continue
  fi
  if [[ "$SCAN_RC" -ne 0 && "$SCAN_RC" -ne 1 ]]; then
    record_error "$label" "the scanner failed (exit $SCAN_RC) after $ATTEMPTS attempt(s): $(tail -n 3 "$log" | tr '\n' ' ' | cut -c1-300)"
    continue
  fi
  if [[ ! -s "$report" ]] || ! jq -e '.results | type == "array"' "$report" > /dev/null 2>&1; then
    record_error "$label" "the scanner produced no usable JSON report (exit $SCAN_RC): $(tail -n 3 "$log" | tr '\n' ' ' | cut -c1-300)"
    continue
  fi

  total="$(jq -r '[.results[].packages[]?] | length' "$report")"
  # The package count is the only signal that the lockfile was really read: a report with no
  # packages is clean by construction.
  if [[ "$total" -eq 0 ]]; then
    record_error "$label" "zero packages were examined in this lockfile, which is not a pass"
    continue
  fi
  # Exit 1 means the scanner saw vulnerabilities. A report that then lists none was cut short.
  if [[ "$SCAN_RC" -eq 1 && "$(jq -r '[.results[].packages[]?.vulnerabilities[]?] | length' "$report")" -eq 0 ]]; then
    record_error "$label" "the scanner exited 1 (vulnerabilities found) but its report lists none"
    continue
  fi
  if [[ "$is_fixture" -eq 1 ]]; then
    FIXTURE_EXAMINED=$((FIXTURE_EXAMINED + total))
  else
    EXAMINED=$((EXAMINED + total))
  fi

  # One entry per advisory. Severity is the database's own word; when it has none, the group's
  # CVSS score is ranked (9 critical, 7 high, 4 moderate, above 0 low). An advisory that cannot be
  # ranked is NEVER dropped: it is kept as "unknown severity" and fails at every level.
  # The planted control is read at "low" whatever the level: it proves the scanner can see a known
  # red, and a stricter --level must not make that proof read as a blind scanner.
  entry_level="$LEVEL"
  [[ "$is_fixture" -eq 1 ]] && entry_level="low"
  jq -c --arg dir "$label" --arg level "$entry_level" '
    {low: 1, moderate: 2, high: 3, critical: 4} as $rank
    | .results[].packages[]?
    | . as $p
    | .vulnerabilities[]?
    | . as $v
    | (($v.database_specific.severity // "") | if type == "string" then ascii_downcase else "" end
       | if . == "medium" then "moderate" else . end) as $word
    | ([$p.groups[]? | select(((.ids // []) | index($v.id)) != null) | .max_severity
        | (try tonumber catch null) | select(. != null)] | max) as $score
    | (if $rank[$word] != null then $word
       elif $score == null or $score <= 0 then null
       elif $score >= 9 then "critical"
       elif $score >= 7 then "high"
       elif $score >= 4 then "moderate"
       else "low" end) as $known
    | select($known == null or $rank[$known] >= $rank[$level])
    | {dir: $dir, id: ($v.id | tostring), aliases: ([$v.aliases[]? | tostring]),
       severity: ($known // "unknown severity"),
       name: "\($p.package.name // "?")@\($p.package.version // "?")",
       title: (($v.summary // "(no title)") | gsub("[\\r\\n]+"; " "))}
  ' "$report" >> "$WORK/found.jsonl"
done

if [[ "$TOTAL" -gt 0 && "$EXAMINED" -eq 0 && ! -s "$WORK/errors.jsonl" ]]; then
  record_error "(tree)" "zero packages were examined across $TOTAL lockfile(s), which is not a pass"
fi

# ─── split into fixture, hits and allowlisted ──────────────────────────────
jq -sc 'unique_by([.dir, .id])' "$WORK/found.jsonl" > "$WORK/found.unique.json"
jq -c --arg fx "$FIXTURE_LABEL" 'map(select(.dir != $fx))' "$WORK/found.unique.json" > "$WORK/real.json"
jq -c --rawfile allow "$WORK/allow.txt" '
  ($allow | split("\n") | map(select(length > 0))) as $ok
  | map(select(([.id] + .aliases) as $ids | any($ids[]; . as $i | $ok | index($i)) | not))' "$WORK/real.json" > "$WORK/hits.json"
jq -c --rawfile allow "$WORK/allow.txt" '
  ($allow | split("\n") | map(select(length > 0))) as $ok
  | map(select(([.id] + .aliases) as $ids | any($ids[]; . as $i | $ok | index($i))))' "$WORK/real.json" > "$WORK/allowlisted.json"

echo null > "$WORK/fixture.json"
if [[ -n "$FIXTURE_LOCK" ]]; then
  jq -c --arg dir "$FIXTURE_LABEL" --arg pkg "$FIXTURE_PACKAGE" --argjson n "$FIXTURE_EXAMINED" \
    '{package: $pkg, examined: $n, advisories: ([.[] | select(.dir == $dir) | .id] | unique)}' "$WORK/found.unique.json" > "$WORK/fixture.json"
  if [[ "$SCANNER_OK" -eq 1 && "$FIXTURE_EXAMINED" -gt 0 && "$(jq -r '.advisories | length' "$WORK/fixture.json")" -eq 0 ]]; then
    record_error "$FIXTURE_LABEL" "the planted fixture ($FIXTURE_PACKAGE) produced no advisory, so this run cannot prove the scan still finds a known red"
  fi
fi

if [[ "$ZERO_REAL_OK" -eq 1 ]]; then
  # The vacuity guard: with no real lock the only evidence the scan works is the control. It must
  # have been read (a package count above zero) and must have produced an advisory in THIS run.
  control_advisories="$(jq -r '(.advisories // []) | length' "$WORK/fixture.json" 2> /dev/null || echo 0)"
  case "$control_advisories" in ''|*[!0-9]*) control_advisories=0 ;; esac
  if [[ "$FIXTURE_EXAMINED" -le 0 || "$control_advisories" -eq 0 ]]; then
    record_error "$FIXTURE_LABEL" "no bun.lock is tracked and the planted control did not come back red (packages $FIXTURE_EXAMINED, advisories $control_advisories), so nothing in this run shows the scan works"
  fi
fi

HITS="$(jq 'length' "$WORK/hits.json")"
ALLOWLISTED="$(jq 'length' "$WORK/allowlisted.json")"
ERRORS="$(jq -s 'length' "$WORK/errors.jsonl")"

echo ""
jq -r '.[] | "  ✗ \(.dir): \(.id) [\(.severity)] \(.name): \(.title)"' "$WORK/hits.json"
jq -r '.[] | "  ⚠ \(.dir): \(.id) [\(.severity)] \(.title) (allowlisted)"' "$WORK/allowlisted.json"
echo ""
echo "  examined $EXAMINED package(s) in $TOTAL bun.lock file(s): $HITS hit(s), $ALLOWLISTED allowlisted, $ERRORS scan error(s)"
if [[ -n "$FIXTURE_LOCK" ]]; then
  echo "  fixture: scanned $FIXTURE_PACKAGE ($FIXTURE_EXAMINED package(s)), advisories: $(jq -r '.advisories | join(",")' "$WORK/fixture.json") (a control, not counted as hits)"
fi

if [[ -n "$SUMMARY_OUT" ]]; then
  jq -n --arg level "$LEVEL" --argjson examined "$EXAMINED" --argjson npm "$NPM_LOCKS" \
        --argjson dirs "$(printf '%s\n' "${LABELS[@]-}" | jq -R . | jq -sc 'map(select(length > 0))')" \
        --slurpfile hits "$WORK/hits.json" --slurpfile allowlisted "$WORK/allowlisted.json" \
        --slurpfile errors "$WORK/errors.jsonl" --slurpfile fixture "$WORK/fixture.json" '
    {source: "osv-scanner on bun.lock", level: $level, examined: $examined, dirs: $dirs,
     hits: ($hits[0] | map(del(.aliases))), allowlisted: ($allowlisted[0] | map(del(.aliases))),
     errors: $errors, fixture: null, control: $fixture[0], npm_locks: $npm}
  ' > "$SUMMARY_OUT"
fi

if [[ "$ERRORS" -gt 0 ]]; then
  echo "  RESULT: CANNOT AUDIT (exit 2). The scan did not complete, so nothing here is a pass."
  exit 2
fi
if [[ "$HITS" -gt 0 ]]; then
  echo "  RESULT: ADVISORIES (exit 1)."
  exit 1
fi
echo "  RESULT: clean (exit 0)."
