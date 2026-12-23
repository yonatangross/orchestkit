#!/bin/bash
# Eval-harness guard: compare.sh compares two dry runs or two live runs, never a mix.
#
# A dry run has no agent routing (0 percent), so a live run beside it showed a gain of up to 100
# points that nobody measured, with exit 0. The real compare.sh runs here on made-up summaries.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

PASS=0; FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); sed 's/^/      /' "$TMP/out"; }

echo "=== compare.sh refuses a mix of dry and live results ==="

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-compare.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
TREE="$TMP/evals"
mkdir -p "$TREE/scripts" "$TREE/results/with-index" "$TREE/results/without-index"
cp "$PROJECT_ROOT/tests/evals/scripts/compare.sh" "$TREE/scripts/"

# summary <mode> <dry_run of the summary> <dry_run of test 1> <dry_run of test 2> <agent rate>
summary() {
    jq -n --argjson dry "$2" --argjson one "$3" --argjson two "$4" --argjson agent "$5" \
        '{dry_run: $dry, total: 2, build_rate: 100, lint_rate: 100, test_rate: 100, agent_rate: $agent, total_duration: 1,
          tests: [{id: "a", dry_run: $one}, {id: "b", dry_run: $two}]}' > "$TREE/results/$1/summary.json"
}
# expect <status> <label>: runs compare.sh. The comparison of the case before stays in place on
# purpose: after a refusal there must be none, neither a new one nor the old one.
expect() {
    local rc=0
    bash "$TREE/scripts/compare.sh" > "$TMP/out" 2>&1 || rc=$?
    if [[ "$rc" -ne "$1" ]]; then
        bad "$2 (rc=$rc, want $1)"
    elif [[ "$1" -ne 0 && -e "$TREE/comparison.json" ]]; then
        bad "$2: refused, but a comparison is there"
    elif [[ "$1" -eq 0 && ! -s "$TREE/comparison.json" ]]; then
        bad "$2: no comparison was written"
    else
        ok "$2"
    fi
}

summary with-index true true true 0
summary without-index true true true 0
expect 0 "two dry runs compare"

summary with-index false false false 80
summary without-index false false false 75
expect 0 "two live runs compare"

summary without-index true true true 0
expect 1 "live with-index against dry without-index is refused"

summary with-index true true true 0
summary without-index true true true 0
expect 0 "two dry runs compare again"
summary without-index false false false 80
expect 1 "dry with-index against live without-index is refused"

summary with-index false false true 40
summary without-index false false true 40
expect 1 "a filtered live run beside older dry results is refused"

summary with-index null null null 80
summary without-index null null null 75
expect 1 "results that do not say what they are, are refused"

summary with-index true true true 0
summary without-index true true true 0
expect 0 "two dry runs compare once more"
rm "$TREE/results/without-index/summary.json"
expect 1 "a missing result leaves no old comparison"

echo ""
echo "  Passed: $PASS  Failed: $FAIL"
[[ $FAIL -eq 0 ]]
