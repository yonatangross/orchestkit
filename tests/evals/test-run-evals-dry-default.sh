#!/bin/bash
# Eval-harness guard: run-evals.sh never starts a paid model run unless it is asked to.
#
# The golden runner used to start one model run per golden test as soon as a `claude` was on the
# PATH. Now the default is a dry run and a real run needs --live. This test runs the REAL script
# against a fake `claude` that only records that it was called, and with no `claude` at all for the
# last case, so it fails when the default flips back.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

PASS=0; FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "=== run-evals.sh is a dry run by default ==="

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-evals-dry.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# A private copy with one golden test, so the run never touches the real results folder.
TREE="$TMP/tests/evals"
mkdir -p "$TREE/scripts" "$TREE/golden" "$TMP/bin"
cp "$PROJECT_ROOT/tests/evals/scripts/run-evals.sh" "$TREE/scripts/"
cp "$PROJECT_ROOT/tests/evals/golden/documentation.yaml" "$TREE/golden/"
export CALLS="$TMP/calls"
printf '#!/bin/bash\necho called >> "$CALLS"\n' > "$TMP/bin/claude"
chmod +x "$TMP/bin/claude"

# run <args...>: status in RC, output in $TMP/out, number of model starts in STARTS
run() {
    : > "$CALLS"
    RC=0
    PATH="$TMP/bin:$PATH" bash "$TREE/scripts/run-evals.sh" "$@" > "$TMP/out" 2>&1 || RC=$?
    STARTS="$(awk 'END { print NR }' "$CALLS")"
}
dry_run_field() { jq -r '.dry_run' "$TREE/results/with-index/summary.json"; }

run
if [[ "$RC" -eq 0 && "$STARTS" -eq 0 && "$(dry_run_field)" == true ]]; then
    ok "no switch, claude installed: dry run, 0 model starts"
else
    bad "no switch must be a dry run (rc=$RC, model starts=$STARTS)"
    tail -5 "$TMP/out"
fi

# The second workflow invocation must also require a command line opt-in.
EVAL_MODE=without-index LIVE=true run
if [[ "$RC" -eq 0 && "$STARTS" -eq 0 ]] && jq -e '.dry_run == true' "$TREE/results/without-index/summary.json" >/dev/null; then
    ok "without-index with inherited LIVE=true: dry run, 0 model starts"
else
    bad "an inherited variable must not opt in (rc=$RC, model starts=$STARTS)"
fi

run --dry-run
if [[ "$RC" -eq 0 && "$STARTS" -eq 0 ]]; then
    ok "--dry-run: 0 model starts"
else
    bad "--dry-run started $STARTS (rc=$RC)"
fi

# Control: the fake is reachable, so the zero above means something.
run --live
if [[ "$RC" -eq 0 && "$STARTS" -eq 1 && "$(dry_run_field)" == false ]]; then
    ok "--live: 1 model start for 1 golden test"
else
    bad "--live must start one model run per test (rc=$RC, model starts=$STARTS)"
    tail -5 "$TMP/out"
fi

run --lve
if [[ "$RC" -eq 2 && "$STARTS" -eq 0 ]]; then
    ok "an unknown switch is refused"
else
    bad "a typo ran anyway (rc=$RC, model starts=$STARTS)"
fi

RC=0
PATH="/usr/bin:/bin" bash "$TREE/scripts/run-evals.sh" --live > "$TMP/out" 2>&1 || RC=$?
if [[ "$RC" -eq 1 ]] && grep -q "needs the claude CLI" "$TMP/out"; then
    ok "--live without the CLI fails and does not fall back to a dry run"
else
    bad "--live without the CLI should fail (rc=$RC)"
fi

echo ""
echo "  Passed: $PASS  Failed: $FAIL"
[[ $FAIL -eq 0 ]]
