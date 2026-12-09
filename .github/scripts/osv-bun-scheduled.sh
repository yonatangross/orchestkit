#!/usr/bin/env bash
# The bun.lock step of .github/workflows/npm-audit-scheduled.yml (Bun move, step 2).
#
# Runs the OSV scan of every tracked bun.lock with its red control, and turns a red outcome into a
# visible item through the same script the npm side uses (.github/scripts/open-audit-issue.sh):
#   scan exit 1 (advisories)     one issue per advisory set, opened or updated
#   scan exit 2 (cannot audit)   the cannot-audit issue, opened or updated, never claiming a hit
#   scan exit 0                  nothing is opened
# The step is red on both red outcomes, and also when the issue could not be opened.
#
# It takes NO arguments, on purpose: the workflow cannot narrow the scan (no --dir, no --level) by
# editing its `run:` line, and .github/scripts/check-lockfile-coverage.sh checks the one call below.
#
# Env: GH_TOKEN (issues: write), GITHUB_REPOSITORY, AUDIT_RUN_URL (optional), RUNNER_TEMP (optional).
# Exit status: 0 clean, 1 advisories or cannot audit (an item was opened or updated, or the attempt
# is in the log), 2 called with arguments.
# Test seams: ORK_OSV_SCAN and ORK_OSV_ISSUE replace the two scripts (tests/ci/fault-arms/osv-bun-locks.sh).

set -euo pipefail

if [[ $# -gt 0 ]]; then
  echo "osv-bun-scheduled: takes no arguments (the scan is always the whole tree), got: $*" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCAN="${ORK_OSV_SCAN:-$SCRIPT_DIR/osv-bun-locks.sh}"
ISSUE="${ORK_OSV_ISSUE:-$SCRIPT_DIR/open-audit-issue.sh}"
SUMMARY="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/osv-bun-summary.json"
RUN_URL="${AUDIT_RUN_URL:-}"
rm -f "$SUMMARY"

status=0
bash "$SCAN" --prove-red --summary-out "$SUMMARY" || status=$?

if [[ "$status" -eq 0 ]]; then
  exit 0
fi

ISSUE_ARGS=(--summary "$SUMMARY" --label security)
if [[ -n "$RUN_URL" ]]; then
  ISSUE_ARGS+=(--run-url "$RUN_URL")
fi

# Exit 1 is a hit only when the summary really lists one; anything else is "cannot audit".
hits=0
if [[ -s "$SUMMARY" ]]; then
  hits="$(jq -r '.hits | length' "$SUMMARY" 2> /dev/null || echo 0)"
fi
issue_status=0
if [[ "$status" -eq 1 && "$hits" =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::The OSV scan found $hits advisory(ies) in a bun.lock at moderate or above that are not allowlisted."
  bash "$ISSUE" --mode advisories "${ISSUE_ARGS[@]}" || issue_status=$?
else
  echo "::error::The OSV scan of bun.lock could not complete (status ${status}), so nothing here is a pass."
  bash "$ISSUE" --mode cannot-audit --reason "the OSV scan of bun.lock did not complete (status ${status})" \
    "${ISSUE_ARGS[@]}" || issue_status=$?
fi
if [[ "$issue_status" -ne 0 ]]; then
  echo "::error::The issue for this outcome could not be opened or updated (status ${issue_status})."
fi
exit 1
