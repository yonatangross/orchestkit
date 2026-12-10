#!/usr/bin/env bash
# Test: no workflow job holds id-token: write next to a model step (#4748 P0, #4747).
#
# Three layers, so the check cannot pass by being blind:
#   1. bad fixtures must go RED for the stated reason (job block, workflow block,
#      write-all), read from the failure message, not just the exit code
#   2. good fixtures must stay green, including a comment that mentions `claude -p`
#      in an id-token job and a model job that overrides a workflow-level grant
#   3. the real shipped workflows must be green, and the run must have SEEN model
#      jobs (a detector that sees none is blind, exit 2, never a pass)
# A fixture with no model step at all must exit 2 (blind), proving that guard.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$ROOT/scripts/ci/check-model-job-privileges.py"
FIX="$ROOT/tests/ci/fixtures/model-job-privileges"
FAILED=0

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=$((FAILED + 1)); }

# run NAME: sets OUT and RC for a fixture root
run() {
  set +e
  OUT="$(python3 "$CHECK" "$FIX/$1")"
  RC=$?
  set -e
}
has() { case "$OUT" in *"$1"*) return 0 ;; esac; return 1; }

[ -f "$CHECK" ] || { echo "FAIL: $CHECK missing"; exit 1; }

run bad-job-perm
if [ "$RC" -eq 1 ] && has "job 'triage' runs a model step and holds id-token: write"; then pass "job-level id-token with a claude action goes red"; else fail "bad-job-perm rc=$RC out=$OUT"; fi

run bad-workflow-perm
if [ "$RC" -eq 1 ] && has "job 'classify'"; then pass "workflow-level id-token with claude -p goes red"; else fail "bad-workflow-perm rc=$RC out=$OUT"; fi

run bad-write-all
if [ "$RC" -eq 1 ] && has "job 'summarize'"; then pass "write-all with npx claude-code goes red"; else fail "bad-write-all rc=$RC out=$OUT"; fi

run ok-job-override
if [ "$RC" -eq 0 ] && has "1 model jobs"; then pass "model job that overrides the workflow grant is green"; else fail "ok-job-override rc=$RC out=$OUT"; fi

run ok-comment-only
if [ "$RC" -eq 0 ] && has "1 model jobs"; then pass "a comment naming claude -p in an id-token job is green"; else fail "ok-comment-only rc=$RC out=$OUT"; fi

run blind
if [ "$RC" -eq 2 ] && has "UNOBSERVABLE"; then pass "no model job seen is UNOBSERVABLE, not a pass"; else fail "blind rc=$RC out=$OUT"; fi

# The real shipped workflows, in the same harness.
set +e
REAL="$(python3 "$CHECK" "$ROOT")"
REAL_RC=$?
set -e
if [ "$REAL_RC" -eq 0 ]; then
  pass "shipped workflows are green"
else
  fail "shipped workflows rc=$REAL_RC: $REAL"
fi
# Floor: the real run must have seen model jobs (the count is in the OK line).
COUNT="$(printf '%s' "$REAL" | sed -n 's/.* \([0-9][0-9]*\) model jobs.*/\1/p')"
if [ -n "$COUNT" ] && [ "$COUNT" -ge 3 ]; then
  pass "the real run saw $COUNT model jobs (floor 3)"
else
  fail "the real run saw '${COUNT:-none}' model jobs, below the floor of 3: $REAL"
fi

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED failure(s)"
  exit 1
fi
echo "all passed"
