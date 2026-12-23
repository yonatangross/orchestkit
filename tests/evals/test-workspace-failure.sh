#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/ork-workspace.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/scripts" "$work/golden"
cp "$root/scripts/run-evals.sh" "$work/scripts/"
cp "$root/golden/documentation.yaml" "$work/golden/"
export TEST_FILTER='' EVAL_MODE=fixture
if TMPDIR="$work/missing" bash "$work/scripts/run-evals.sh" --dry-run > "$work/log" 2>&1; then
    echo "FAIL: workspace allocation unexpectedly succeeded"
    exit 1
fi
grep -q 'mktemp' "$work/log"
if [[ -e "$work/results" ]]; then
    echo "FAIL: created results before workspace allocation"
    exit 1
fi
TMPDIR="$work" bash "$work/scripts/run-evals.sh" --dry-run > "$work/log" 2>&1
jq -e '.dry_run and .total == 1' "$work/results/fixture/summary.json" >/dev/null
if TEST_FILTER=no-such-test TMPDIR="$work" bash "$work/scripts/run-evals.sh" --dry-run > "$work/log" 2>&1; then
    echo "FAIL: a filter without a match reported success"
    exit 1
fi
grep -q 'No golden tests selected' "$work/log"
if grep -q 'unbound variable' "$work/log"; then
    echo "FAIL: cleanup without a workspace hit an unset array"
    exit 1
fi
echo "PASS: results follow workspace allocation, an empty selection fails"
