#!/usr/bin/env bash
# Vulnerability counts for the advisory reports (the Quality Report and the nightly health
# report), from the same OSV scan the required Dependency Audit job runs over every bun.lock.
#
# Those reports used to run `npm audit --json || true` at the root and read a missing count as
# 0. With no package-lock.json npm answers ENOLOCK, so they published "0 critical, 0 high" for
# an audit that never ran. This script has two answers and no default:
#
#   {"measured":true,"critical":N,"high":N,"medium":N,"low":N,"allowlisted":N,"trees":N,"packages":N}
#   {"measured":false,"reason":"..."}
#
# measured is true only when osv-bun-locks.sh finished (exit 0 or 1), recorded no error, read at
# least one tree, saw its planted control come back red in the same run, and left no npm tree
# out. The second shape carries no counts, so a reader cannot print a number from it. An advisory
# the database gives no severity is counted as high, because the gate fails on it at every level.
# The reason is one of the fixed sentences below and never holds scanner or advisory text.
#
# Usage: .github/scripts/osv-counts.sh [--root DIR]
# One JSON line on stdout, the scan's own log on stderr. Always exits 0 after printing: the
# answer is in the JSON. Needs osv-scanner on PATH (install-osv-scanner.sh); without it the
# answer is "not measured".

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

not_measured() {
  jq -cn --arg reason "$1" '{measured: false, reason: $reason}'
  exit 0
}

ARGS=()
if [[ "${1:-}" == "--root" ]]; then
  ARGS=(--root "${2:?--root needs a directory}")
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-osv-counts.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

status=0
bash "$SCRIPT_DIR/osv-bun-locks.sh" ${ARGS[@]+"${ARGS[@]}"} --level low --prove-red \
  --summary-out "$WORK/summary.json" >&2 || status=$?

if [[ "$status" -ne 0 && "$status" -ne 1 ]]; then
  not_measured "the OSV scan did not complete"
fi
if ! jq -e '
    (.errors | type == "array" and length == 0) and (.hits | type == "array")
    and (.allowlisted | type == "array") and (.dirs | length > 0) and (.examined > 0)
    and ((.control.advisories // []) | length > 0)' "$WORK/summary.json" > /dev/null 2>&1; then
  not_measured "the OSV scan left no usable summary"
fi
if ! jq -e '.npm_locks == 0' "$WORK/summary.json" > /dev/null; then
  not_measured "a package-lock.json is tracked, which the OSV scan does not read"
fi

jq -c '
  (reduce .hits[].severity as $s ({critical: 0, high: 0, moderate: 0, low: 0};
     .[if has($s) then $s else "high" end] += 1)) as $n
  | {measured: true, critical: $n.critical, high: $n.high, medium: $n.moderate, low: $n.low,
     allowlisted: (.allowlisted | length), trees: (.dirs | length), packages: .examined}' "$WORK/summary.json"
