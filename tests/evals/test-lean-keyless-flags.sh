#!/bin/bash
# Eval-harness guard: keyless classifier calls must run lean (#3000)
#
# Without an API key the runners cannot use --bare, so every `claude -p`
# call loads the whole interactive context (MCP servers, every installed skill,
# hooks, CLAUDE.md). Measured on the trigger classifier: 105k cache tokens and
# 0.07 to 0.106 USD per call, against 4k tokens and 0.0009 USD per call with
# the lean flag set. A seed of 717 calls costs 50 to 76 USD instead of under 1.
#
# This test runs the REAL trigger runner against a fake `claude` that records
# its arguments and working directory, so it fails when the flags are removed
# from the call line (break the thing it checks) rather than grepping text.
#
# Reference: #3000

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[1;33m'; NC=$'\033[0m'
PASS=0; FAIL=0
log_pass() { echo "  ${GREEN}✓${NC} $1"; PASS=$((PASS + 1)); }
log_fail() { echo "  ${RED}✗${NC} $1"; FAIL=$((FAIL + 1)); }
section() { echo; echo "${YELLOW}$1${NC}"; }

# The env var that switches the runners to --bare. Named through a variable so
# the test can set it for one child process without a literal assignment.
KEY_VAR="ANTHROPIC_API_""KEY"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
trap 'rm -rf "$TMP"' EXIT

echo "=========================================="
echo "  Lean keyless eval calls (#3000)"
echo "=========================================="

# A private copy of the harness so the run never touches the real results dir.
TREE="$TMP/tree"
mkdir -p "$TREE/tests/evals/skills" "$TREE/plugins/ork" "$TMP/bin"
cp -R "$PROJECT_ROOT/tests/evals/scripts" "$TREE/tests/evals/scripts"
cp "$PROJECT_ROOT/tests/evals/skills/commit.eval.yaml" "$TREE/tests/evals/skills/"
ln -s "$PROJECT_ROOT/plugins/ork/skills" "$TREE/plugins/ork/skills"

# Fake claude: record cwd and one line of arguments per call, answer with a valid envelope.
FAKE="$TMP/bin/claude"
printf '%s\n' \
    '#!/bin/bash' \
    'printf "%s\n" "$PWD" > "$FAKE_LOG.d/$$.cwd"' \
    'line="$(printf "%s " "$@" | tr "\n" " ")"' \
    'printf "%s\n" "$line" > "$FAKE_LOG.d/$$.args"' \
    'printf "%s" "{\"structured_output\":{\"skill_triggered\":true,\"skill_name\":\"ork:commit\",\"confidence\":0.9}}"' \
    > "$FAKE"
chmod +x "$FAKE"

# One file per call: parallel workers appending multi-KB lines to a shared file interleave.
export FAKE_LOG="$TMP/calls"
mkdir -p "$FAKE_LOG.d"
read_args() { cat "$FAKE_LOG.d"/*.args 2>/dev/null; }
read_cwd() { cat "$FAKE_LOG.d"/*.cwd 2>/dev/null; }

(
    cd "$TREE" || exit 1
    env -u "$KEY_VAR" PATH="$TMP/bin:$PATH" EVAL_MAX_PARALLEL=2 \
        bash tests/evals/scripts/run-trigger-eval.sh commit --reps 1 --force \
        > "$TMP/run.log" 2>&1 < /dev/null
)

# ---------------------------------------------------------------------------
section "1. The harness really called claude (non-vacuity)"
# ---------------------------------------------------------------------------
CALLS=$(read_args | grep -c . || true)
if [[ "${CALLS:-0}" -ge 5 ]]; then
    log_pass "fake claude saw $CALLS classifier calls"
else
    log_fail "fake claude saw ${CALLS:-0} calls (expected at least 5); run log: $(tail -3 "$TMP/run.log" | tr '\n' ' ')"
fi

# ---------------------------------------------------------------------------
section "2. Every keyless call carries the lean flag set"
# ---------------------------------------------------------------------------
for flag in "--strict-mcp-config" "--disable-slash-commands" "--setting-sources" "--tools"; do
    MISSING=$(read_args | grep -vc -- "$flag" || true)
    if [[ "${CALLS:-0}" -ge 1 && "${MISSING:-1}" -eq 0 ]]; then
        log_pass "every call has $flag"
    else
        log_fail "${MISSING:-?} of ${CALLS:-0} calls lack $flag"
    fi
done

# ---------------------------------------------------------------------------
section "3. Calls run outside the repo (no project CLAUDE.md or settings)"
# ---------------------------------------------------------------------------
CWD_LINES=$(read_cwd | grep -c . || true)
# Match on the unique mktemp name: TMPDIR may end in a slash and macOS resolves /var to /private/var.
INSIDE=$(read_cwd | grep -c -F "/$(basename "$TMP")/tree" || true)
if [[ "${CALLS:-0}" -ge 1 && "${CWD_LINES:-0}" -eq "${CALLS:-0}" && "${INSIDE:-1}" -eq 0 ]]; then
    log_pass "all $CWD_LINES calls ran outside the harness tree"
else
    log_fail "${INSIDE:-?} of ${CWD_LINES:-0} recorded calls ran inside the harness tree (calls: ${CALLS:-0}, first cwd: $(read_cwd | head -1))"
fi

# ---------------------------------------------------------------------------
section "4. With a key set the bare path is untouched (no lean flags)"
# ---------------------------------------------------------------------------
rm -f "$FAKE_LOG.d"/*
(
    cd "$TREE" || exit 1
    env "$KEY_VAR=placeholder" PATH="$TMP/bin:$PATH" EVAL_MAX_PARALLEL=2 \
        bash tests/evals/scripts/run-trigger-eval.sh commit --reps 1 --force \
        > "$TMP/run-bare.log" 2>&1 < /dev/null
)
BARE_CALLS=$(read_args | grep -c -- "--bare" || true)
LEAN_IN_BARE=$(read_args | grep -c -- "--strict-mcp-config" || true)
if [[ "${BARE_CALLS:-0}" -ge 1 && "${LEAN_IN_BARE:-1}" -eq 0 ]]; then
    log_pass "keyed run uses --bare only"
else
    log_fail "keyed run: ${BARE_CALLS:-0} calls with --bare, ${LEAN_IN_BARE:-?} with lean flags"
fi

# ---------------------------------------------------------------------------
section "5. The description rewrite call is lean, pinned and outside the repo"
# ---------------------------------------------------------------------------
# optimize-description.sh asks claude to rewrite a fixed text: no tools needed.
rm -f "$FAKE_LOG.d"/*
mkdir -p "$TREE/src"
ln -sfn "$PROJECT_ROOT/src/skills" "$TREE/src/skills"
(
    cd "$TREE" || exit 1
    env -u "$KEY_VAR" PATH="$TMP/bin:$PATH" EVAL_MAX_PARALLEL=2 \
        bash tests/evals/scripts/optimize-description.sh commit --max-iter 1 --reps 1 \
        > "$TMP/run-opt.log" 2>&1 < /dev/null
)
REWRITE_ARGS=$(grep -h -- "--output-format text" "$FAKE_LOG.d"/*.args 2>/dev/null | head -1 || true)
REWRITE_FILE=$(grep -l -- "--output-format text" "$FAKE_LOG.d"/*.args 2>/dev/null | head -1 || true)
if [[ -z "$REWRITE_ARGS" ]]; then
    log_fail "no rewrite call seen (non-vacuity); run log: $(tail -3 "$TMP/run-opt.log" | tr '\n' ' ')"
else
    for flag in "--model haiku" "--strict-mcp-config" "--disable-slash-commands" "--setting-sources" "--tools"; do
        if [[ "$REWRITE_ARGS" == *"$flag"* ]]; then log_pass "rewrite call has $flag"; else log_fail "rewrite call lacks $flag: $REWRITE_ARGS"; fi
    done
    REWRITE_CWD=$(cat "${REWRITE_FILE%.args}.cwd" 2>/dev/null || true)
    if [[ -n "$REWRITE_CWD" && "$REWRITE_CWD" != *"/$(basename "$TMP")/tree"* ]]; then
        log_pass "rewrite call ran outside the harness tree"
    else
        log_fail "rewrite call cwd: ${REWRITE_CWD:-<none>}"
    fi
fi

echo
echo "=========================================="
echo "  Passed: $PASS  Failed: $FAIL"
echo "=========================================="
[[ "$FAIL" -eq 0 ]]
