#!/bin/bash
# Eval-harness guard: --tag must select every spec that carries the tag (#3000)
#
# run-trigger-eval.sh picked specs with `yq -r '.tags[]' f | grep -q "$TAG"`.
# Under `set -o pipefail` (eval-common.sh) grep -q exits on the first match, yq
# is killed by SIGPIPE, the pipeline reports failure and the spec is dropped.
# The memory spec was silently left out of `--all --tag core` (15 of 16 run), so
# a seed built from it would have looked complete while missing a skill.
#
# The expected set is computed WITHOUT a pipe (yq output captured first), and the
# runner's dry run must list exactly that set.
#
# Reference: #3000

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; NC=$'\033[0m'
PASS=0; FAIL=0
log_pass() { echo "  ${GREEN}✓${NC} $1"; PASS=$((PASS + 1)); }
log_fail() { echo "  ${RED}✗${NC} $1"; FAIL=$((FAIL + 1)); }

echo "=========================================="
echo "  Trigger runner --tag selection (#3000)"
echo "=========================================="

TAG="core"
EXPECTED=""
for f in "$PROJECT_ROOT"/tests/evals/skills/*.eval.yaml; do
    tags="$(yq -r '.tags[]' "$f" 2>/dev/null)"
    if grep -qxF "$TAG" <<< "$tags"; then
        EXPECTED+="$(basename "$f" .eval.yaml)"$'\n'
    fi
done
EXPECTED="$(printf '%s' "$EXPECTED" | sort)"
EXPECTED_N="$(printf '%s\n' "$EXPECTED" | grep -c .)"

# Non-vacuity: the tag must select a real population, and it must include memory,
# the spec the pipe used to drop.
if [[ "$EXPECTED_N" -ge 10 ]] && grep -qx "memory" <<< "$EXPECTED"; then
    log_pass "tag '$TAG' selects $EXPECTED_N specs including memory"
else
    log_fail "expected set is wrong or empty ($EXPECTED_N specs); cannot judge the runner"
fi

DRY="$(cd "$PROJECT_ROOT" && bash tests/evals/scripts/run-trigger-eval.sh --all --tag "$TAG" --dry-run 2>&1 < /dev/null | sed 's/\x1b\[[0-9;]*m//g')"
GOT="$(printf '%s\n' "$DRY" | sed -n 's/.*TRIGGER EVAL — \([a-z0-9-]*\).*/\1/p; s/^ *\([a-z0-9-]*\): CACHED.*/\1/p' | sort)"
GOT_N="$(printf '%s\n' "$GOT" | grep -c .)"

if [[ "$GOT" == "$EXPECTED" ]]; then
    log_pass "runner selects the same $GOT_N specs"
else
    MISSING="$(comm -23 <(printf '%s\n' "$EXPECTED") <(printf '%s\n' "$GOT") | tr '\n' ' ')"
    log_fail "runner selects $GOT_N of $EXPECTED_N specs; missing: ${MISSING:-none}"
fi

echo
echo "=========================================="
echo "  Passed: $PASS  Failed: $FAIL"
echo "=========================================="
[[ "$FAIL" -eq 0 ]]
