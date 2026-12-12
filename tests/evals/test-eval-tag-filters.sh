#!/bin/bash
# Eval-harness guard: tag filters must select every spec that carries the tag (#3000)
#
# run-agent-eval.sh, run-quality-eval.sh and run-full-eval.sh picked specs with
# `yq -r '.tags[]' f | grep -q "$TAG"`. Under `set -o pipefail` grep -q exits on
# the first match, yq dies of SIGPIPE, the pipeline reports failure and the spec
# is dropped. Measured before the fix: agent tag 'agent' ran 6 of 29, quality tag
# 'core' ran 15 of 16, tier 2 'background' collected 16 of 22. A run built from
# those looked complete while missing skills and agents. run-trigger-eval.sh had
# the same bug (see test-trigger-tag-filter.sh).
#
# The expected sets are computed WITHOUT a pipe (yq output captured first).
#
# Reference: #3000

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SCRIPTS="$PROJECT_ROOT/tests/evals/scripts"

RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[1;33m'; NC=$'\033[0m'
PASS=0; FAIL=0
log_pass() { echo "  ${GREEN}✓${NC} $1"; PASS=$((PASS + 1)); }
log_fail() { echo "  ${RED}✗${NC} $1"; FAIL=$((FAIL + 1)); }
section() { echo; echo "${YELLOW}$1${NC}"; }

echo "=========================================="
echo "  Eval runner tag filters (#3000)"
echo "=========================================="

# Count specs in <dir> with a non-empty <key> list and the exact tag <tag>. No pipe.
expected_count() {
    local dir="$1" key="$2" tag="$3" n=0 f c t
    for f in "$PROJECT_ROOT/tests/evals/$dir"/*.eval.yaml; do
        c="$(yq -r ".$key | length" "$f" 2>/dev/null)"
        [[ "$c" != "null" && "${c:-0}" -gt 0 ]] || continue
        t="$(yq -r '.tags[]' "$f" 2>/dev/null)"
        if grep -qxF "$tag" <<< "$t"; then n=$((n + 1)); fi
    done
    echo "$n"
}

# ---------------------------------------------------------------------------
section "1. run-agent-eval.sh --all --tag agent"
# ---------------------------------------------------------------------------
EXP="$(expected_count agents agent_evals agent)"
GOT="$(cd "$PROJECT_ROOT" && bash "$SCRIPTS/run-agent-eval.sh" --all --tag agent --dry-run 2>&1 < /dev/null | sed 's/\x1b\[[0-9;]*m//g' | sed -n 's/^ *Agents: \([0-9]*\).*/\1/p' | head -1)"
if [[ "$EXP" -ge 10 && "${GOT:-x}" == "$EXP" ]]; then
    log_pass "agent runner selects all $EXP tagged agent specs"
else
    log_fail "agent runner selects ${GOT:-none} of $EXP"
fi

# ---------------------------------------------------------------------------
section "2. run-quality-eval.sh --all --tag core"
# ---------------------------------------------------------------------------
EXP="$(expected_count skills quality_evals core)"
GOT="$(cd "$PROJECT_ROOT" && bash "$SCRIPTS/run-quality-eval.sh" --all --tag core --dry-run 2>&1 < /dev/null | sed 's/\x1b\[[0-9;]*m//g' | sed -n 's/^ *Skills: \([0-9]*\).*/\1/p' | head -1)"
if [[ "$EXP" -ge 10 && "${GOT:-x}" == "$EXP" ]]; then
    log_pass "quality runner selects all $EXP tagged core specs"
else
    log_fail "quality runner selects ${GOT:-none} of $EXP"
fi

# ---------------------------------------------------------------------------
section "3. run-full-eval.sh tier 2 (tag background)"
# ---------------------------------------------------------------------------
# Source only the collector, not the orchestrator body.
EVALS_DIR="$PROJECT_ROOT/tests/evals"
eval "$(awk '/^collect_tier2_skills\(\) \{/,/^\}/' "$SCRIPTS/run-full-eval.sh")"
if ! declare -F collect_tier2_skills > /dev/null; then
    log_fail "could not source collect_tier2_skills; was it renamed?"
else
    # Tier 2 does not require trigger_evals; count every spec with the tag.
    EXP_ALL=0
    for f in "$EVALS_DIR"/skills/*.eval.yaml; do
        t="$(yq -r '.tags[]' "$f" 2>/dev/null)"
        if grep -qxF "background" <<< "$t"; then EXP_ALL=$((EXP_ALL + 1)); fi
    done
    # Run under the runner's own shell options.
    GOT="$( set -uo pipefail; collect_tier2_skills | grep -c . )"
    # Blind-check floor. 2026-12-11 skill cut: 6 background specs left with their
    # skills (15 to 9), so the floor moved from 10 to 5; the equality check is unchanged.
    if [[ "$EXP_ALL" -ge 5 && "$GOT" == "$EXP_ALL" ]]; then
        log_pass "tier 2 collects all $EXP_ALL background specs"
    else
        log_fail "tier 2 collects $GOT of $EXP_ALL"
    fi
fi

# ---------------------------------------------------------------------------
section "4. Usage text says --tag needs --all (it is ignored without it)"
# ---------------------------------------------------------------------------
for r in run-trigger-eval.sh run-agent-eval.sh run-quality-eval.sh; do
    HELP="$(bash "$SCRIPTS/$r" --help 2>&1 < /dev/null | sed 's/\x1b\[[0-9;]*m//g')"
    if grep -q "(needs --all)" <<< "$HELP" && grep -q -- "--tag" <<< "$HELP"; then
        log_pass "$r usage says --tag needs --all"
    else
        log_fail "$r usage does not say --tag needs --all"
    fi
done

echo
echo "=========================================="
echo "  Passed: $PASS  Failed: $FAIL"
echo "=========================================="
[[ "$FAIL" -eq 0 ]]
