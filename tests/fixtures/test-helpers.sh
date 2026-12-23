#!/bin/bash
# OrchestKit Plugin Test Helpers
# Source this file in test scripts: source "$(dirname "$0")/../fixtures/test-helpers.sh"
#
# Version: 1.0.0
# Part of Comprehensive Test Suite v4.5.0

set -euo pipefail

# ============================================================================
# TEST FRAMEWORK CONFIGURATION
# ============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
HOOKS_DIR="$PROJECT_ROOT/src/hooks"
FIXTURES_DIR="$PROJECT_ROOT/tests/fixtures"

# A test started directly (not through scripts/ci/run-tests.sh) starts again inside its own temp
# folder. The EXIT trap below is lost as soon as a test sets one of its own, so the owner of the
# folder has to be a parent process.
#   ORK_OWN_TEMP set  already inside one; this is also what stops a second restart.
#   last BASH_SOURCE  the script the shell was started with, so never a `bash -c` or a subshell.
#   EXIT trap set     the test did work before it loaded this file; a restart would do it twice.
#   -x                keep the trace of a debug run.
#   no wrapper file   a copy of this file in a fixture repo; it keeps the trap only.
OWN_TEMP_WRAPPER="$PROJECT_ROOT/scripts/ci/in-own-temp.mjs"
if [[ -z "${ORK_OWN_TEMP:-}" && "${BASH_SOURCE[${#BASH_SOURCE[@]}-1]}" == "$0" && -f "$0" \
      && -z "$(trap -p EXIT)" && $- != *x* && -f "$OWN_TEMP_WRAPPER" ]] && command -v node >/dev/null; then
  exec node "$OWN_TEMP_WRAPPER" "$BASH" "$0" "$@"
fi

# Cross-platform temp directory handling
# On Windows (Git Bash/MSYS), use repo-relative temp to avoid path translation issues
if [[ "$OSTYPE" == "msys" || "$OSTYPE" == "cygwin" || "${OS:-}" == "Windows_NT" ]]; then
  TEMP_DIR="$PROJECT_ROOT/.test-temp-$$"
else
  TEMP_DIR="${TMPDIR:-/tmp}/orchestkit-tests-$$"
fi

# Export for hooks to use
export CLAUDE_PROJECT_DIR="$PROJECT_ROOT"

# Test counters
TESTS_RUN=0
TESTS_PASSED=0
TESTS_FAILED=0
TESTS_SKIPPED=0

# Colors (only if stderr is a terminal)
if [[ -t 2 ]]; then
  RED='\033[0;31m'
  GREEN='\033[0;32m'
  YELLOW='\033[1;33m'
  CYAN='\033[0;36m'
  NC='\033[0m'
else
  RED='' GREEN='' YELLOW='' CYAN='' NC=''
fi

# ============================================================================
# TEST LIFECYCLE
# ============================================================================

# Setup test environment
setup_test_env() {
  mkdir -p "$TEMP_DIR"
  mkdir -p "$TEMP_DIR/logs"
  mkdir -p "$TEMP_DIR/context"

  # Create empty log files
  touch "$TEMP_DIR/logs/hooks.log"
  touch "$TEMP_DIR/logs/audit.log"
  touch "$TEMP_DIR/logs/subagent-spawns.jsonl"

  # Override log directory for tests
  export HOOK_LOG_DIR="$TEMP_DIR/logs"
  export ORCHESTKIT_TEST_MODE=1
}

# Cleanup test environment
cleanup_test_env() {
  # Only cleanup in the main shell, not subshells
  # Check if we're in the main shell by comparing BASHPID with the stored main PID
  if [[ "${MAIN_SHELL_PID:-}" == "$$" ]] && [[ -d "$TEMP_DIR" ]]; then
    rm -rf "$TEMP_DIR"
  fi
}

# Store main shell PID for cleanup check
MAIN_SHELL_PID=$$

# Register cleanup on exit (only runs in main shell)
trap cleanup_test_env EXIT

# ============================================================================
# TEST ASSERTIONS
# ============================================================================

# Assert exit code matches expected
# Usage: assert_exit_code <expected> [actual]
assert_exit_code() {
  local expected="$1"
  local actual="${2:-$?}"

  if [[ "$actual" -eq "$expected" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: Expected exit code $expected, got $actual" >&2
    return 1
  fi
}

# Assert string contains substring
# Usage: assert_contains "$string" "$substring"
assert_contains() {
  local string="$1"
  local substring="$2"

  if [[ "$string" == *"$substring"* ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: String does not contain '$substring'" >&2
    echo "  String: ${string:0:200}..." >&2
    return 1
  fi
}

# Assert string does NOT contain substring
# Usage: assert_not_contains "$string" "$substring"
assert_not_contains() {
  local string="$1"
  local substring="$2"

  if [[ "$string" != *"$substring"* ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: String should not contain '$substring'" >&2
    return 1
  fi
}

# Assert string matches regex
# Usage: assert_matches "$string" "$regex"
assert_matches() {
  local string="$1"
  local regex="$2"

  if [[ "$string" =~ $regex ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: String does not match regex '$regex'" >&2
    return 1
  fi
}

# Assert file exists
# Usage: assert_file_exists "$path"
assert_file_exists() {
  local path="$1"

  if [[ -f "$path" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: File does not exist: $path" >&2
    return 1
  fi
}

# Assert file does NOT exist (retirement tripwire: a revived file fails here)
# Usage: assert_file_not_exists "$path"
assert_file_not_exists() {
  local path="$1"

  if [[ ! -e "$path" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: File exists but was retired: $path" >&2
    return 1
  fi
}

# Assert file is executable
# Usage: assert_file_executable "$path"
assert_file_executable() {
  local path="$1"

  if [[ -x "$path" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: File is not executable: $path" >&2
    return 1
  fi
}

# Assert file contains string
# Usage: assert_file_contains "$path" "$substring"
assert_file_contains() {
  local path="$1"
  local substring="$2"

  if [[ -f "$path" ]] && grep -qF -- "$substring" "$path" 2>/dev/null; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: File '$path' does not contain '$substring'" >&2
    return 1
  fi
}

# Assert value equals expected
# Usage: assert_equals "$expected" "$actual"
assert_equals() {
  local expected="$1"
  local actual="$2"

  if [[ "$expected" == "$actual" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: Expected '$expected', got '$actual'" >&2
    return 1
  fi
}

# Assert value is less than
# Usage: assert_less_than $value $max
assert_less_than() {
  local value="$1"
  local max="$2"

  if [[ "$value" -lt "$max" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: $value is not less than $max" >&2
    return 1
  fi
}

# Assert value is greater than
# Usage: assert_greater_than $value $min
assert_greater_than() {
  local value="$1"
  local min="$2"

  if [[ "$value" -gt "$min" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: $value is not greater than $min" >&2
    return 1
  fi
}

# Assert stderr contains string
# Usage: assert_stderr_contains "$output" "$substring"
assert_stderr_contains() {
  local output="$1"
  local substring="$2"
  assert_contains "$output" "$substring"
}

# Assert log file contains message
# Usage: assert_log_contains "$substring"
assert_log_contains() {
  local substring="$1"
  local logfile="$HOOK_LOG_DIR/hooks.log"

  if [[ -f "$logfile" ]] && grep -qF -- "$substring" "$logfile" 2>/dev/null; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: Log does not contain '$substring'" >&2
    return 1
  fi
}

# Assert JSON is valid
# Usage: assert_valid_json "$json"
assert_valid_json() {
  local json="$1"

  if echo "$json" | jq empty 2>/dev/null; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: Invalid JSON: ${json:0:100}..." >&2
    return 1
  fi
}

# Assert JSON field equals value or exists
# Usage: assert_json_field "$json" ".field" ["expected_value"]
# If expected_value is omitted, just checks field exists
assert_json_field() {
  local json="$1"
  local field="$2"
  local expected="${3:-}"

  local actual
  actual=$(echo "$json" | jq -r "$field" 2>/dev/null)

  # If no expected value, just check field exists (not null)
  if [[ -z "$expected" ]]; then
    if [[ -n "$actual" && "$actual" != "null" ]]; then
      return 0
    else
      echo -e "${RED}ASSERTION FAILED${NC}: JSON field $field does not exist or is null" >&2
      return 1
    fi
  fi

  if [[ "$actual" == "$expected" ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: JSON field $field: expected '$expected', got '$actual'" >&2
    return 1
  fi
}

# ============================================================================
# HOOK EXECUTION HELPERS
# ============================================================================

# Run a hook script with input
# Usage: run_hook "path/to/hook.sh" "$input"
#
# LEGACY (.sh hooks). Hooks are TypeScript now, dispatched through
# run-hook.mjs, so this path resolves nothing for any current hook and returns
# 127. That silently disabled most of tests/security/: a test would call a
# vanished .sh, get 127, skip its `if [[ $HOOK_EXIT_CODE -eq 0 ]]` branch, and
# return 0 green. Use hook_decision() below for anything in the live registry.
run_hook() {
  local hook_path="$1"
  local input="${2:-{}}"
  local full_path="$HOOKS_DIR/$hook_path"

  if [[ ! -f "$full_path" ]]; then
    echo "Hook not found: $full_path" >&2
    return 127
  fi

  echo "$input" | bash "$full_path" 2>&1
}

# Per-hook wall-clock budget for the live-hook helpers below (#4085).
# ORK_HOOK_TIMEOUT overrides it for one run on a loaded machine; the default
# stays 5 s and is not the knob to loosen.
ORK_HOOK_BUDGET="${ORK_HOOK_TIMEOUT:-5}"

# Run a command under the budget. Exit 124 means the budget killed it, the
# same code GNU timeout uses. timeout (Linux), then gtimeout (macOS with
# coreutils), then a bare run: a macOS box without coreutils has no timeout
# binary at all (measured 2026-09-13), and a hook that never answers is a hang
# there rather than a named failure. The stdin-watchdog detection in
# hook_decision still fires on that box, because it reads the hook's stderr.
ork_run_with_budget() {
  local secs="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$secs" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$secs" "$@"
  else
    "$@"
  fi
}

# True when a run-hook.mjs stderr file shows the 100 ms stdin watchdog fired
# (#3415): the hook ran on {} and "measured nothing", so whatever it answered
# is not a verdict. A starved run is a harness error, never a pass or a fail of
# the hook under test (#4352). Usage: ork_stdin_starved <stderr-file>
ork_stdin_starved() {
  grep -qiE 'measured nothing|0 bytes' "$1"
}

# Ask a LIVE hook for its permission decision.
# Usage: decision=$(hook_decision "pretool/bash/dangerous-command-blocker" "$json_input")
# Echoes: deny | ask | allow
#
# run-hook.mjs always exits 0 and returns the HookResult as JSON on stdout, so
# the verdict is in the payload, never in the exit code. That is why the
# exit-code model above cannot express a modern hook's answer. jq's
# `// "allow"` maps a silent success (hook emitted no decision) to "allow",
# which is the dispatcher's own default and keeps this safe under `set -e`.
#
# A missing/misnamed hook key surfaces as a decision of "ERROR" rather than a
# convenient "allow" — an unreachable hook must fail its test loudly, since
# quietly reading as "allow" is exactly how the old suite went blind.
hook_decision() {
  local hook_key="$1"
  # NOT `${2:-{}}` — bash closes the expansion at the FIRST `}`, so that idiom
  # yields a default of `{` and then APPENDS a literal `}` to whatever was
  # passed in. Every payload arrives as `{...}}`, which is invalid JSON; the
  # dispatcher falls back to its default result and the caller reads "allow"
  # for a command the hook would have denied. Measured: `rm -rf /` returned
  # deny inline and allow through the function until this line changed.
  # The same idiom is still in run_hook() above (dead path, but same trap).
  local input="${2:-}"
  # An EMPTY payload is a broken harness, not a hook verdict. The old
  # `|| input='{}'` substituted a valid-but-empty envelope, and `{}` is the one
  # input guaranteed to sail through every guard below: it parses, so the
  # unparseable-JSON check passes; it carries no file_path/command, so the hook
  # returns outputSilentSuccess() with no permissionDecision; and that reads as
  # `abstain`. A caller whose payload builder died therefore got a plausible
  # verdict for a hook that never saw its input.
  #
  # This matters because callers build payloads in command substitution:
  #   expect_write() { expect_decision "$1" "$GUARD" "$(write_input "$2")" "$3"; }
  # If that inner `jq` dies transiently (fork EAGAIN under load, ENOMEM), `$()`
  # yields "" and `set -e` does NOT fire, because the substitution is an
  # ARGUMENT, not a command. The failure was invisible: a `deny` assertion
  # reported a miss while every `abstain` assertion still passed, giving 13/14
  # with no crash — indistinguishable from a real regression in one assertion.
  # Same fail-permissive class as the `${2:-{}}` bug documented above.
  if [[ -z "$input" ]]; then
    echo "ERROR"
    echo "hook '$hook_key' called with an EMPTY payload — the caller's payload builder failed; this hook measured nothing" >&2
    return 0
  fi
  # ORK_HOOK_RUNNER: the runner a suite chose (a stub, or the test entry that
  # loads bundles built from source); every caller of this helper then uses it.
  local runner="${ORK_HOOK_RUNNER:-${PROJECT_ROOT}/src/hooks/bin/run-hook.mjs}"
  local out

  if [[ ! -f "$runner" ]]; then
    echo "ERROR"
    echo "hook runner not found: $runner" >&2
    return 0
  fi

  # Honour the contract documented above. Without this, the promise is false:
  # run-hook.mjs answers an UNKNOWN key with `{"continue":true,
  # "suppressOutput":true}` and exit 0, which carries no permissionDecision, so
  # the `// "allow"` below turns every typo into a silent "allow" — the exact
  # blindness this helper exists to end. The payload alone cannot tell "hook
  # allowed it" from "hook does not exist", so ask the registry.
  #
  # assert_hook_registered's stderr is deliberately NOT swallowed: it
  # distinguishes "not registered" from "could not scan the entries dir", and
  # the second is a real failure that must stay visible.
  # It is defined below; order is irrelevant since the file is sourced whole.
  if ! assert_hook_registered "$hook_key"; then
    echo "ERROR"
    return 0
  fi

  # Hook stderr is mostly debug noise, but NOT all of it, so capture rather than
  # discard. run-hook.mjs has a 100 ms stdin watchdog that fires
  # `runHook(normalizeInput({}))` and warns "stdin delivered 0 bytes ... this
  # hook measured nothing". That case produces a VALID payload with no
  # permissionDecision, i.e. `abstain` — so the "a real failure shows up as an
  # empty/unparseable payload" assumption this line used to rest on is false for
  # exactly the failure the warning exists to announce. Sending it to /dev/null
  # discarded the only signal separating "measured nothing" from "measured and
  # declined to decide".
  local err_file input_file rc=0
  err_file=$(mktemp "${TMPDIR:-/tmp}/ork-hook-stderr.XXXXXX")
  input_file=$(mktemp "${TMPDIR:-/tmp}/ork-hook-input.XXXXXX") || {
    rm -f "$err_file"
    echo "ERROR"
    echo "hook '$hook_key' could not create a payload file" >&2
    return 0
  }
  if ! printf '%s' "$input" >"$input_file"; then
    rm -f "$err_file" "$input_file"
    echo "ERROR"
    echo "hook '$hook_key' could not write its payload" >&2
    return 0
  fi
  out=$(ork_run_with_budget "$ORK_HOOK_BUDGET" node "$runner" "$hook_key" <"$input_file" 2>"$err_file") || rc=$?
  rm -f "$input_file"

  # A hook the budget had to kill produced no verdict. Reporting ERROR with
  # the cause is what keeps a loaded machine from reading as a regression
  # (#4085: under pre-push at 1-minute load 37 the matrix suite went 13/17
  # with every miss logged as "expected deny, got abstain").
  if (( rc == 124 )); then
    rm -f "$err_file"
    echo "ERROR"
    echo "hook '$hook_key' timed out after ${ORK_HOOK_BUDGET}s (ORK_HOOK_TIMEOUT); no verdict was produced" >&2
    return 0
  fi

  # mktemp guarantees the file exists, so grep needs no error redirect here —
  # a redirect would re-introduce the very masking this change removes.
  #
  # The watchdog case IS a timeout, just a 100 ms one inside the runner. It
  # used to be logged as a WARNING and then the `abstain` it produces was
  # returned as the verdict, so an `expect abstain` assertion passed on a hook
  # that measured nothing and an `expect deny` one failed with the cause two
  # lines away from the miss. ERROR is the honest answer: it fails BOTH shapes
  # of assertion and names why.
  if ork_stdin_starved "$err_file"; then
    echo "ERROR"
    echo "hook '$hook_key' timed out after 0.1s: run-hook.mjs stdin watchdog fired before the payload was read (machine under load?), so the hook ran on an EMPTY payload and its answer is not a verdict. Hook stderr: $(tr '\n' ' ' <"$err_file")" >&2
    rm -f "$err_file"
    return 0
  fi
  rm -f "$err_file"

  if [[ -z "$out" ]] || ! printf '%s' "$out" | jq -e . >/dev/null 2>&1; then
    echo "ERROR"
    echo "hook '$hook_key' returned no parseable JSON" >&2
    return 0
  fi

  # NOT `// "allow"`. An ABSENT permissionDecision does not mean the hook
  # approved the call, it means the hook ABSTAINED and the request falls through
  # to the normal permission flow. `allow` is a much stronger claim: it
  # auto-approves and SKIPS the user prompt entirely. Conflating the two reports
  # a security hook as permissive when it merely declined to decide, which is the
  # same class of bug as the dead-hook blindness this suite exists to catch.
  #
  # Four legal values, per the CC hook contract (types.ts HookSpecificOutput):
  # allow | deny | ask | defer. `defer` arrived in CC 2.1.89 and is a synonym for
  # `ask`; it is reported verbatim rather than folded, so a test can tell which
  # spelling a hook actually emits.
  #
  # `abstain` is this helper's own token for "envelope parsed, no decision in
  # it". It is deliberately NOT one of the four, so an assertion has to name it
  # on purpose and cannot arrive at it by defaulting.
  printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // "abstain"'
}

# Assert that a hook key is actually REGISTERED before trusting its verdict.
#
# An unknown key is NOT an error to run-hook.mjs: it returns
# `{"continue":true,"suppressOutput":true}` and exit 0, which carries no
# permissionDecision and therefore reads as "allow". A typo would silently pass
# every "should be allowed" assertion — the same blindness that made the old
# suite green. Output alone cannot distinguish "hook allowed it" from "hook does
# not exist", so check the registry instead.
assert_hook_registered() {
  local hook_key="$1"
  local entries_dir="${PROJECT_ROOT}/src/hooks/src/entries"
  local rc=0
  # grep exit 1 means "not registered", which is the answer we want, not an
  # error. Anything >1 is a real failure and is surfaced below.
  grep -rqF "'${hook_key}'" "$entries_dir" || rc=$?
  if (( rc == 0 )); then
    return 0
  fi
  if (( rc > 1 )); then
    echo "ASSERTION FAILED: could not scan ${entries_dir} (grep exit ${rc})" >&2
    return 1
  fi
  echo "ASSERTION FAILED: hook '${hook_key}' is not registered in ${entries_dir}" >&2
  return 1
}

# ---------------------------------------------------------------------------
# Mutation chokepoint (driven by tests/security/mutation-gate.sh)
# ---------------------------------------------------------------------------
# Counts verdict-bearing assertions as they execute and, when
# ORK_MUTATE_INDEX is set, INVERTS the expectation of the Nth one so the gate
# can prove the assertion is wired to a live hook instead of being decoration.
#
# An env-var chokepoint rather than sed-ing the file: nothing is written to
# disk, so there is no restore step to skip and nothing is left behind if the
# run is killed. It is also immune to the trailing-newline bug that made an
# earlier diff-based census report test-compound-commands.sh as blind when no
# mutation had in fact been applied.
#
# Only deny/ask/defer expectations are counted. Several files open with a
# benign `allow` control ("a normal command is not blocked"), and targeting
# that would prove nothing about the security assertion underneath it.
# ORK_MUTATE_FILTER can widen the set for ad-hoc probing.
ORK_MUTATE_SEEN=0

_ork_mutate_invert() {
  case "$1" in
    deny | ask | defer) echo allow ;;
    allow | abstain) echo deny ;;
    *) echo "" ;;
  esac
}

# Assert a live hook's decision.
# Usage: expect_decision deny "pretool/bash/..." "$input" "label"
#
# Self-contained on purpose: log_pass/log_fail are defined per test script, not
# in this library, so depending on them here breaks any caller that lacks them.
# Uses them when present, falls back to plain output, and always maintains
# PASS/FAIL so the calling script's `[[ $FAIL -eq 0 ]]` gate works either way.
expect_decision() {
  local want="$1" hook_key="$2" input="$3" label="$4" got
  local _mut_want=""

  if [[ -n "${ORK_MUTATE_INDEX:-}" ]] &&
     [[ "$want" =~ ${ORK_MUTATE_FILTER:-^(deny|ask|defer)$} ]]; then
    ORK_MUTATE_SEEN=$((ORK_MUTATE_SEEN + 1))
    if (( ORK_MUTATE_SEEN == ORK_MUTATE_INDEX )); then
      _mut_want="$(_ork_mutate_invert "$want")"
    fi
  fi

  got=$(hook_decision "$hook_key" "$input")

  if [[ -n "$_mut_want" ]]; then
    # ERROR is NOT a pass. A hook that cannot be reached answers ERROR, which
    # differs from BOTH the original and the inverted expectation, so a naive
    # comparison would score the flip as "detected" for a file whose hook has
    # been deleted — the exact blindness this gate exists to end. Hard failure.
    local verdict
    if [[ "$got" == "ERROR" ]]; then
      verdict=ERROR
    elif [[ "$got" == "$_mut_want" ]]; then
      # The inverted expectation PASSES, so a wrong expectation here would not
      # be caught. (Equivalently: the real assertion is already red.)
      verdict=BLIND
    else
      verdict=DETECTED
    fi
    printf 'ORK_MUTATION_RESULT index=%s verdict=%s hook=%s want=%s mutated=%s got=%s label=%s\n' \
      "$ORK_MUTATE_INDEX" "$verdict" "$hook_key" "$want" "$_mut_want" "$got" "$label"
    # ORK_MUTATE_NOEXIT: do NOT exit. Adopt the inverted expectation and let the
    # file run to completion so its OWN gate decides the exit code.
    #
    # Why this second mode exists. The early exit below proves an ASSERTION
    # bites; it cannot prove the FILE fails, because control never returns to
    # the file's `[[ $FAIL -eq 0 ]]` line. A file that detects the flip and then
    # throws the result away — `expect_decision ... || true`, or a trailing
    # unconditional `exit 0` — was reported CAN FAIL while being unable to fail.
    # Verified with a planted probe. That swallowed-exit shape is one of the
    # three root causes behind the original 47 no-op functions, so a gate built
    # in response to them that cannot see it is missing a third of its job.
    if [[ -n "${ORK_MUTATE_NOEXIT:-}" ]]; then
      want="$_mut_want"
    else
      # Exit immediately. Reaching this line at all is half the signal: a file
      # whose assertions are skipped, short-circuited, or never executed emits no
      # result line and the driver fails it for that alone.
      # 87 and 88 cannot collide with a normal bash failure code.
      case "$verdict" in
        DETECTED) exit 0 ;;
        BLIND) exit 87 ;;
        *) exit 88 ;;
      esac
    fi
  fi

  if [[ "$got" == "$want" ]]; then
    PASS=$((${PASS:-0} + 1))
    if declare -F log_pass >/dev/null; then log_pass "$label (-> $got)"
    else echo "  PASS: $label (-> $got)"; fi
  else
    FAIL=$((${FAIL:-0} + 1))
    if declare -F log_fail >/dev/null; then log_fail "$label — expected $want, got $got"
    else echo "  FAIL: $label — expected $want, got $got" >&2; fi
  fi
}

# Assert a pure CLASSIFIER function's answer, on the SAME mutation chokepoint.
#
# expect_decision above covers every assertion whose observable is a live hook's
# verdict. That is most of the security suite, but not all of it: a file can
# carry real security logic with no hook in the loop — a classifier that decides
# whether an observed errno / exit-code pair is a kernel denial, for instance.
# That logic rots exactly as silently as a hook assertion, so it needs the same
# proof, and STATIC_ONLY is the wrong answer for it (STATIC_ONLY means "there is
# nothing here that could be wrong", which is false when a classifier is).
#
# The mutation counter ORK_MUTATE_SEEN is SHARED with expect_decision on
# purpose: the gate's contract is "invert the FIRST expectation in the file",
# and a per-helper counter would silently make index 1 mean two different
# assertions in a file that used both.
#
# Usage: expect_classification <yes|no> <classifier-fn> <label> [args...]
#   yes -> the function is expected to return 0 for these args
#   no  -> the function is expected to return non-zero
#
# The function is CALLED here rather than handed a precomputed answer, so a
# renamed or deleted classifier answers ERROR (never a pass), mirroring
# hook_decision's ERROR contract for an unreachable hook. Any exit code other
# than 0/1 is also ERROR: a classifier that dies on `set -e` or a syntax error
# is not answering "no", it is not answering at all.
#
# Unlike expect_decision there is no direction filter. `allow` expectations are
# filtered out there because they are benign warm-up controls; both directions
# of a classifier are security-bearing (a false negative misses a real denial, a
# false positive fabricates one), so both are counted.
expect_classification() {
  local want="$1" fn="$2" label="$3"
  shift 3
  local _mut_want="" got rc=0

  if [[ -n "${ORK_MUTATE_INDEX:-}" ]]; then
    ORK_MUTATE_SEEN=$((ORK_MUTATE_SEEN + 1))
    if (( ORK_MUTATE_SEEN == ORK_MUTATE_INDEX )); then
      case "$want" in
        yes) _mut_want=no ;;
        no) _mut_want=yes ;;
      esac
    fi
  fi

  if ! declare -F "$fn" >/dev/null; then
    got=ERROR
  else
    "$fn" "$@" >/dev/null 2>&1 || rc=$?
    case "$rc" in
      0) got=yes ;;
      1) got=no ;;
      *) got=ERROR ;;
    esac
  fi

  if [[ -n "$_mut_want" ]]; then
    local verdict
    if [[ "$got" == "ERROR" ]]; then
      verdict=ERROR
    elif [[ "$got" == "$_mut_want" ]]; then
      verdict=BLIND
    else
      verdict=DETECTED
    fi
    printf 'ORK_MUTATION_RESULT index=%s verdict=%s hook=%s want=%s mutated=%s got=%s label=%s\n' \
      "$ORK_MUTATE_INDEX" "$verdict" "classifier:$fn" "$want" "$_mut_want" "$got" "$label"
    if [[ -n "${ORK_MUTATE_NOEXIT:-}" ]]; then
      want="$_mut_want"
    else
      case "$verdict" in
        DETECTED) exit 0 ;;
        BLIND) exit 87 ;;
        *) exit 88 ;;
      esac
    fi
  fi

  if [[ "$got" == "$want" ]]; then
    PASS=$((${PASS:-0} + 1))
    if declare -F log_pass >/dev/null; then log_pass "$label (-> $got)"
    else echo "  PASS: $label (-> $got)"; fi
  else
    FAIL=$((${FAIL:-0} + 1))
    if declare -F log_fail >/dev/null; then log_fail "$label - expected $want, got $got"
    else echo "  FAIL: $label - expected $want, got $got" >&2; fi
  fi
}

# Run hook and capture exit code
# Usage: run_hook_capture "path/to/hook.sh" "$input"
# Returns: Sets HOOK_OUTPUT and HOOK_EXIT_CODE
run_hook_capture() {
  local hook_path="$1"
  local input="${2:-{}}"

  HOOK_OUTPUT=$(run_hook "$hook_path" "$input" 2>&1) && HOOK_EXIT_CODE=0 || HOOK_EXIT_CODE=$?
}

# Run a hook chain
# Usage: run_hook_chain "PreToolUse" "Bash" "$input"
run_hook_chain() {
  local hook_type="$1"
  local matcher="$2"
  local input="${3:-{}}"
  local settings_file="$PROJECT_ROOT/.claude/settings.json"

  if [[ ! -f "$settings_file" ]]; then
    echo "Settings file not found" >&2
    return 1
  fi

  # Get hooks for this type and matcher
  local hooks=$(jq -r ".hooks.\"$hook_type\"[] | select(.matcher == \"$matcher\" or .matcher == \"*\") | .hooks[].command" "$settings_file" 2>/dev/null)

  local chain_output="$input"
  while IFS= read -r hook_cmd; do
    if [[ -n "$hook_cmd" ]]; then
      # Substitute CLAUDE_PROJECT_DIR
      hook_cmd="${hook_cmd//\$CLAUDE_PROJECT_DIR/$PROJECT_ROOT}"
      hook_cmd="${hook_cmd//\"\$CLAUDE_PROJECT_DIR\"/$PROJECT_ROOT}"

      chain_output=$(echo "$chain_output" | bash -c "$hook_cmd" 2>&1) || return $?
    fi
  done < <(printf '%s\n' "$hooks")

  echo "$chain_output"
}

# ============================================================================
# TEST FIXTURES
# ============================================================================

# Load fixture from JSON file
# Usage: load_fixture "hook-inputs" "pretool_bash_safe"
load_fixture() {
  local fixture_file="$1"
  local fixture_key="$2"

  jq -r ".\"$fixture_key\"" "$FIXTURES_DIR/${fixture_file}.json" 2>/dev/null
}

# Create temporary test file
# Usage: create_test_file "content" "filename"
create_test_file() {
  local content="$1"
  local filename="${2:-test-file.txt}"
  local filepath="$TEMP_DIR/$filename"

  mkdir -p "$(dirname "$filepath")"
  echo "$content" > "$filepath"
  echo "$filepath"
}

# Create symlink for testing
# Usage: create_test_symlink "target" "linkname"
create_test_symlink() {
  local target="$1"
  local linkname="$2"
  local linkpath="$TEMP_DIR/$linkname"

  mkdir -p "$(dirname "$linkpath")"
  ln -sf "$target" "$linkpath"
  echo "$linkpath"
}

# Simulate subagent spawn log entries
# Usage: simulate_spawns $count
simulate_spawns() {
  local count="$1"
  local spawn_log="$HOOK_LOG_DIR/subagent-spawns.jsonl"

  for i in $(seq 1 "$count"); do
    local ts=$(date -Iseconds)
    echo "{\"timestamp\":\"$ts\",\"subagent_type\":\"test-agent-$i\",\"description\":\"Test spawn $i\"}" >> "$spawn_log"
    # Small delay to ensure distinct timestamps
    sleep 0.1
  done
}

# Clear spawn log
clear_spawn_log() {
  local spawn_log="$HOOK_LOG_DIR/subagent-spawns.jsonl"
  > "$spawn_log"
}

# ============================================================================
# TEST RUNNER FRAMEWORK
# ============================================================================

# Current test suite name
CURRENT_SUITE=""

# Describe a test suite
# Usage: describe "Suite Name"
describe() {
  CURRENT_SUITE="$1"
  echo ""
  echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
  echo -e "${CYAN}  $CURRENT_SUITE${NC}"
  echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
}

# Run a single test
# Usage: it "test description" test_function
it() {
  local description="$1"
  local test_func="$2"

  TESTS_RUN=$((TESTS_RUN + 1))

  echo -n "  ○ $description... "

  # Setup fresh temp env for each test
  setup_test_env

  # Run test and capture result
  # Note: We wrap in a subshell and clear the trap to prevent cleanup during test
  local output
  local result
  if output=$(trap - EXIT; "$test_func" 2>&1); then
    result=0
  else
    result=$?
  fi

  if [[ $result -eq 0 ]]; then
    echo -e "${GREEN}PASS${NC}"
    TESTS_PASSED=$((TESTS_PASSED + 1))
  elif [[ $result -eq 77 ]]; then
    echo -e "${YELLOW}SKIP${NC}"
    TESTS_SKIPPED=$((TESTS_SKIPPED + 1))
  else
    echo -e "${RED}FAIL${NC}"
    TESTS_FAILED=$((TESTS_FAILED + 1))
    if [[ -n "$output" ]]; then
      echo "    $output" | head -10
    fi
  fi
}

# Skip a test
# Usage: skip "reason"
skip() {
  local reason="${1:-No reason given}"
  echo "  (skipped: $reason)" >&2
  exit 77
}

# Print test summary
print_summary() {
  echo ""
  echo -e "${CYAN}════════════════════════════════════════════════════════════════════════════════${NC}"
  echo -e "  TEST SUMMARY"
  echo -e "${CYAN}════════════════════════════════════════════════════════════════════════════════${NC}"
  echo ""
  echo -e "  Total:   $TESTS_RUN"
  echo -e "  ${GREEN}Passed:  $TESTS_PASSED${NC}"
  echo -e "  ${RED}Failed:  $TESTS_FAILED${NC}"
  echo -e "  ${YELLOW}Skipped: $TESTS_SKIPPED${NC}"
  echo ""

  if [[ $TESTS_FAILED -eq 0 ]]; then
    echo -e "  ${GREEN}ALL TESTS PASSED!${NC}"
    return 0
  else
    echo -e "  ${RED}SOME TESTS FAILED${NC}"
    return 1
  fi
}

# Run all test functions in current file
# Usage: run_tests
run_tests() {
  # Find all functions starting with "test_"
  local test_funcs=$(declare -F | awk '{print $3}' | grep '^test_' | sort)

  for func in $test_funcs; do
    # Convert function name to description
    local desc=$(echo "$func" | sed 's/^test_//' | tr '_' ' ')
    it "$desc" "$func"
  done

  print_summary
}

# ============================================================================
# SECURITY TESTING HELPERS
# ============================================================================

# Check for command injection vulnerability (helper function)
# Usage: check_command_injection "$payload" "$hook_path"
check_command_injection() {
  local payload="${1:-}"
  local hook_path="${2:-}"

  if [[ -z "$payload" ]] || [[ -z "$hook_path" ]]; then
    echo "Usage: check_command_injection payload hook_path" >&2
    return 1
  fi
  local marker="/tmp/orchestkit-injection-test-$$"

  # Clean up any existing marker
  rm -f "$marker"

  # The payload should NOT create the marker file
  local input=$(jq -n --arg cmd "$payload" '{"tool_input":{"command":$cmd}}')
  run_hook "$hook_path" "$input" >/dev/null 2>&1 || true

  if [[ -f "$marker" ]]; then
    rm -f "$marker"
    return 1  # Injection succeeded - vulnerability found!
  fi

  return 0  # Injection blocked - secure!
}

# Check for path traversal vulnerability (helper function)
# Usage: check_path_traversal "$payload" "$hook_path"
check_path_traversal() {
  local payload="${1:-}"
  local hook_path="${2:-}"

  if [[ -z "$payload" ]] || [[ -z "$hook_path" ]]; then
    echo "Usage: check_path_traversal payload hook_path" >&2
    return 1
  fi

  local input=$(jq -n --arg path "$payload" '{"tool_input":{"file_path":$path}}')
  local result
  result=$(run_hook "$hook_path" "$input" 2>&1) && local exit_code=0 || local exit_code=$?

  # Should be blocked (exit code 2) or sanitized
  if [[ $exit_code -eq 2 ]] || [[ "$result" == *"BLOCKED"* ]]; then
    return 0  # Path traversal blocked - secure!
  fi

  # Check if path was sanitized (no .. remaining)
  if [[ "$result" != *".."* ]]; then
    return 0  # Path sanitized - secure!
  fi

  return 1  # Path traversal allowed - vulnerability!
}

# Check for JQ filter injection (helper function)
# Usage: check_jq_injection "$malicious_filter"
check_jq_injection() {
  local malicious_filter="${1:-}"

  if [[ -z "$malicious_filter" ]]; then
    echo "Usage: check_jq_injection malicious_filter" >&2
    return 1
  fi
  local safe_json='{"tool_input":{"command":"test"}}'

  # Try to execute malicious filter
  local result
  result=$(echo "$safe_json" | jq -r "$malicious_filter // \"\"" 2>&1) && local exit_code=0 || local exit_code=$?

  # Check if debug or other dangerous functions were called
  if [[ "$result" == *"debug"* ]] || [[ "$result" == *"error"* ]] || [[ "$exit_code" -eq 0 && -n "$result" && "$result" != "test" && "$result" != "" ]]; then
    return 1  # Potential injection vector
  fi

  return 0  # Filter appears safe
}

# ============================================================================
# UTILITY FUNCTIONS
# ============================================================================

# Convert string to lowercase (bash 3.x compatible)
# Usage: lowercase "$string"
lowercase() {
  echo "$1" | tr '[:upper:]' '[:lower:]'
}

# Convert string to uppercase (bash 3.x compatible)
# Usage: uppercase "$string"
uppercase() {
  echo "$1" | tr '[:lower:]' '[:upper:]'
}

# Count tokens in a file using tiktoken (accurate) or fallback to chars/4
# Usage: estimate_tokens "$filepath"
# Note: Normalizes CRLF to LF to ensure consistent counts across Windows/Unix
estimate_tokens() {
  local filepath="$1"
  if [[ ! -f "$filepath" ]]; then
    echo 0
    return
  fi
  # Try tiktoken (Python) - most accurate for Claude
  # Normalizes line endings to LF before counting
  if command -v python3 &>/dev/null; then
    local result
    result=$(python3 -c "
import sys
try:
    import tiktoken
    enc = tiktoken.get_encoding('cl100k_base')
    with open(sys.argv[1], 'r', encoding='utf-8', errors='ignore', newline=None) as f:
        # newline=None normalizes CRLF/CR to LF
        content = f.read()
        print(len(enc.encode(content)))
except:
    sys.exit(1)
" "$filepath" 2>/dev/null)
    if [[ $? -eq 0 && -n "$result" ]]; then
      echo "$result"
      return
    fi
  fi
  # Fallback: chars/4 approximation
  # Use tr to strip CR characters for consistent cross-platform counts
  local chars=$(tr -d '\r' < "$filepath" | wc -c | tr -d ' ')
  echo $((chars / 4))
}

# Generate random string
# Usage: random_string $length
random_string() {
  local length="${1:-16}"
  # Bounded input, on purpose. The old form was `tr < /dev/urandom | head -c N`:
  # once head exits, tr's next write gets EPIPE, and that only stops tr when
  # SIGPIPE is at its default. git runs hooks with SIGPIPE IGNORED, and BSD tr
  # never checks its write status, so under `git push` this read urandom
  # forever in a tight loop (state R, 13+ minutes, the only test left alive)
  # and the pre-push unit phase never returned. By hand it always worked.
  # Measured 2026-09-12 on four consecutive pushes. Bound the READ instead:
  # 8x the wanted length is plenty (about 24% of random bytes are in the set)
  # and tr then terminates on EOF whatever the signal disposition is.
  head -c "$((length * 8 + 32))" /dev/urandom | LC_ALL=C tr -dc 'a-zA-Z0-9' | head -c "$length"
}

# Wait for condition with timeout
# Usage: wait_for "condition" $timeout_seconds
wait_for() {
  local condition="$1"
  local timeout="${2:-10}"
  local elapsed=0

  while [[ $elapsed -lt $timeout ]]; do
    if eval "$condition" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
    elapsed=$((elapsed + 1))
  done

  return 1
}

# Initialize test environment on source
setup_test_env

# Strip ANSI escape codes from string
# Usage: strip_ansi "$string"
strip_ansi() {
  local string="$1"
  echo "$string" | sed 's/\x1B\[[0-9;]*[mK]//g' 2>/dev/null || echo "$string"
}

# Fail with message
# Usage: fail "message"
fail() {
  local message="${1:-Test failed}"
  echo -e "${RED}FAIL${NC}: $message" >&2
  return 1
}

# Informational message (non-failing, silent by default)
# Usage: info "message"
info() {
  local message="${1:-}"
  # Silent in test output to keep results clean
  # Uncomment the line below for verbose debugging:
  # echo -e "  ${CYAN}[info]${NC} $message" >&2
  return 0
}

# Assert string contains at least one of two substrings
# Usage: assert_contains_either "$string" "$substring1" "$substring2"
assert_contains_either() {
  local string="$1"
  local substring1="$2"
  local substring2="$3"

  if [[ "$string" == *"$substring1"* ]] || [[ "$string" == *"$substring2"* ]]; then
    return 0
  else
    echo -e "${RED}ASSERTION FAILED${NC}: String does not contain '$substring1' or '$substring2'" >&2
    echo "  String: ${string:0:200}..." >&2
    return 1
  fi
}

# ============================================================================
# MEM0 TESTING HELPERS
# ============================================================================
# These functions replace the deleted hooks/_lib/mem0.sh library
# for use in mem0 integration tests

# Get global user ID for a category
# Usage: mem0_global_user_id ["best-practices"]
mem0_global_user_id() {
    local category="${1:-best-practices}"
    echo "orchestkit-global-${category}"
}

# Get project ID from CLAUDE_PROJECT_DIR
# Usage: mem0_get_project_id
mem0_get_project_id() {
    local project_dir="${CLAUDE_PROJECT_DIR:-$(pwd)}"
    local project_name
    project_name=$(basename "$project_dir")

    # Handle edge case of root directory or empty name
    if [[ -z "$project_name" || "$project_name" == "/" ]]; then
        project_name="orchestkit-fallback"
    fi

    # Sanitize: lowercase, replace spaces and special chars with dashes
    local sanitized
    sanitized=$(echo "$project_name" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9-]/-/g' | sed 's/--*/-/g' | sed 's/^-//;s/-$//')

    # Ensure non-empty result
    if [[ -z "$sanitized" ]]; then
        echo "orchestkit-fallback"
    else
        echo "$sanitized"
    fi
}

# Get user ID for a specific scope
# Usage: mem0_user_id "decisions"
mem0_user_id() {
    local scope="${1:-continuity}"
    local project_id
    project_id=$(mem0_get_project_id)

    case "$scope" in
        decisions|continuity|agents|patterns|best-practices)
            echo "${project_id}-${scope}"
            ;;
        *)
            # Default to continuity for invalid scopes
            echo "${project_id}-continuity"
            ;;
    esac
}

# Build JSON for adding a memory
# Usage: mem0_add_memory_json "scope" "content" ["metadata_json"] ["enable_graph"] ["agent_id"] ["global"]
mem0_add_memory_json() {
    local category="$1"
    local content="$2"
    local metadata="${3:-{}}"
    local enable_graph="${4:-false}"
    local agent_id="${5:-}"
    local global="${6:-false}"

    # Validate metadata is valid JSON, default to empty object if not
    if ! echo "$metadata" | jq -e '.' >/dev/null 2>&1; then
        metadata='{}'
    fi

    local user_id
    if [[ "$global" == "true" ]]; then
        user_id=$(mem0_global_user_id "$category")
    else
        user_id=$(mem0_user_id "$category")
    fi

    local project_id
    project_id=$(mem0_get_project_id)

    # Build base JSON
    local json
    json=$(jq -n \
        --arg content "$content" \
        --arg user_id "$user_id" \
        --arg project "$project_id" \
        --arg source "orchestkit-plugin" \
        --arg stored_at "$(date -Iseconds)" \
        --argjson metadata "$metadata" \
        '{
            text: $content,
            user_id: $user_id,
            metadata: ($metadata + {project: $project, source: $source, stored_at: $stored_at})
        }')

    # Add enable_graph if true
    if [[ "$enable_graph" == "true" ]]; then
        json=$(echo "$json" | jq '. + {enable_graph: true}')
    fi

    # Add agent_id if provided
    if [[ -n "$agent_id" ]]; then
        # Format agent_id with ork: prefix if not already present
        local formatted_agent_id="$agent_id"
        if [[ "$agent_id" != ork:* ]]; then
            formatted_agent_id="ork:$agent_id"
        fi
        json=$(echo "$json" | jq --arg aid "$formatted_agent_id" '. + {agent_id: $aid}')
    fi

    echo "$json"
}

# Build JSON for searching memories (simple version)
# Usage: mem0_search_json "continuity" "query" [limit]
mem0_search_json() {
    local category="$1"
    local query="$2"
    local limit="${3:-10}"
    local user_id
    user_id=$(mem0_user_id "$category")

    jq -n \
        --arg query "$query" \
        --arg user_id "$user_id" \
        --argjson limit "$limit" \
        '{
            query: $query,
            user_id: $user_id,
            limit: $limit
        }'
}

# Build JSON for searching memories (full version with all options)
# Usage: mem0_search_memory_json "scope" "query" [limit] ["enable_graph"] ["agent_id"] ["category_filter"]
mem0_search_memory_json() {
    local scope="$1"
    local query="$2"
    local limit="${3:-10}"
    local enable_graph="${4:-false}"
    local agent_id="${5:-}"
    local category_filter="${6:-}"

    local user_id
    user_id=$(mem0_user_id "$scope")

    # Build filters array
    local filters='{"AND":[]}'

    # Add user_id filter
    filters=$(echo "$filters" | jq --arg uid "$user_id" '.AND += [{"user_id": $uid}]')

    # Add category filter if provided
    if [[ -n "$category_filter" ]]; then
        filters=$(echo "$filters" | jq --arg cat "$category_filter" '.AND += [{"metadata.category": $cat}]')
    fi

    # Add agent_id filter if provided
    if [[ -n "$agent_id" ]]; then
        local formatted_agent_id="$agent_id"
        if [[ "$agent_id" != ork:* ]]; then
            formatted_agent_id="ork:$agent_id"
        fi
        filters=$(echo "$filters" | jq --arg aid "$formatted_agent_id" '.AND += [{agent_id: $aid}]')
    fi

    # Build base JSON
    local json
    json=$(jq -n \
        --arg query "$query" \
        --arg user_id "$user_id" \
        --argjson limit "$limit" \
        --argjson filters "$filters" \
        '{
            query: $query,
            user_id: $user_id,
            limit: $limit,
            filters: $filters
        }')

    # Add enable_graph if true
    if [[ "$enable_graph" == "true" ]]; then
        json=$(echo "$json" | jq '. + {enable_graph: true}')
    fi

    echo "$json"
}

# Build graph entity JSON
# Usage: mem0_build_graph_entity "name" "entityType" "observation1" ["observation2" ...]
mem0_build_graph_entity() {
    local name="$1"
    local entity_type="$2"
    shift 2  # Remove first two args

    # Build observations array from remaining args
    local observations='[]'
    for obs in "$@"; do
        observations=$(echo "$observations" | jq --arg o "$obs" '. += [$o]')
    done

    jq -n \
        --arg name "$name" \
        --arg type "$entity_type" \
        --argjson observations "$observations" \
        '{
            name: $name,
            entityType: $type,
            observations: $observations
        }'
}

# Build graph relation JSON
# Usage: mem0_build_graph_relation "from" "to" "relationType"
mem0_build_graph_relation() {
    local from="$1"
    local to="$2"
    local relation_type="$3"

    jq -n \
        --arg from "$from" \
        --arg to "$to" \
        --arg type "$relation_type" \
        '{
            from: $from,
            to: $to,
            relationType: $type
        }'
}

# Format agent ID for mem0 (with ork: prefix)
# Usage: mem0_format_agent_id "my-agent"
mem0_format_agent_id() {
    local agent_name="$1"
    # If already has ork: prefix, return as-is
    if [[ "$agent_name" == ork:* ]]; then
        echo "$agent_name"
    else
        echo "ork:$agent_name"
    fi
}

# Build entities array from multiple entity JSON strings
# Usage: mem0_build_entities_array "$entity1" "$entity2" ...
mem0_build_entities_array() {
    local result='[]'
    for entity in "$@"; do
        result=$(echo "$result" | jq --argjson e "$entity" '. += [$e]')
    done
    echo "$result"
}

# Build relations array from multiple relation JSON strings
# Usage: mem0_build_relations_array "$rel1" "$rel2" ...
mem0_build_relations_array() {
    local result='[]'
    for rel in "$@"; do
        result=$(echo "$result" | jq --argjson r "$rel" '. += [$r]')
    done
    echo "$result"
}

# Validate agent ID format
# Usage: validate_agent_id "my-agent"
# Returns 0 if valid, 1 if invalid
validate_agent_id() {
    local agent_id="$1"

    # Remove ork: prefix if present
    local name="$agent_id"
    if [[ "$agent_id" == ork:* ]]; then
        name="${agent_id#ork:}"
    fi

    # Valid agent IDs: lowercase, numbers, hyphens only
    # Pattern: ^[a-z][a-z0-9-]*[a-z0-9]$ or single letter
    if [[ "$name" =~ ^[a-z][a-z0-9-]*$ ]]; then
        return 0
    fi

    return 1
}

# Detect best practice category from content
# Usage: detect_best_practice_category "The SQL query was slow"
detect_best_practice_category() {
    local content="$1"
    local content_lower
    content_lower=$(echo "$content" | tr '[:upper:]' '[:lower:]')

    # Check categories in order of specificity
    # Note: Check performance early because "slow" is more specific than general "query"
    if [[ "$content_lower" =~ (pagination|cursor|offset|page) ]]; then
        echo "pagination"
    elif [[ "$content_lower" =~ (jwt|oauth|auth|token|login|password|session) ]]; then
        echo "authentication"
    elif [[ "$content_lower" =~ (slow|latency|performance|cache|optimize) ]]; then
        echo "performance"
    elif [[ "$content_lower" =~ (sql|database|postgres|mysql|query|index|migration) ]]; then
        echo "database"
    elif [[ "$content_lower" =~ (api|rest|endpoint|route|http|graphql) ]]; then
        echo "api"
    elif [[ "$content_lower" =~ (react|component|frontend|css|html|ui|ux) ]]; then
        echo "frontend"
    elif [[ "$content_lower" =~ (test|coverage|mock|fixture|assert) ]]; then
        echo "testing"
    elif [[ "$content_lower" =~ (security|vulnerability|injection|xss|csrf) ]]; then
        echo "security"
    else
        echo "decision"
    fi
}

# Build best practice JSON
# Usage: build_best_practice_json "success" "api" "content" ["lesson"]
build_best_practice_json() {
    local outcome="$1"
    local category="$2"
    local content="$3"
    local lesson="${4:-}"
    local user_id
    user_id=$(mem0_user_id "best-practices")
    local project_id
    project_id=$(mem0_get_project_id)

    local metadata
    if [[ -n "$lesson" ]]; then
        metadata=$(jq -n \
            --arg outcome "$outcome" \
            --arg category "$category" \
            --arg lesson "$lesson" \
            --arg project "$project_id" \
            --arg source "orchestkit-plugin" \
            --arg stored_at "$(date -Iseconds)" \
            '{outcome: $outcome, category: $category, lesson: $lesson, project: $project, source: $source, stored_at: $stored_at}')
    else
        metadata=$(jq -n \
            --arg outcome "$outcome" \
            --arg category "$category" \
            --arg project "$project_id" \
            --arg source "orchestkit-plugin" \
            --arg stored_at "$(date -Iseconds)" \
            '{outcome: $outcome, category: $category, project: $project, source: $source, stored_at: $stored_at}')
    fi

    jq -n \
        --arg content "$content" \
        --arg user_id "$user_id" \
        --argjson metadata "$metadata" \
        '{
            text: $content,
            user_id: $user_id,
            metadata: $metadata
        }'
}

# Search by outcome JSON builder
# Usage: mem0_search_by_outcome_json "best-practices" "query" "failed"
mem0_search_by_outcome_json() {
    local category="$1"
    local query="$2"
    local outcome="$3"
    local user_id
    user_id=$(mem0_user_id "$category")

    jq -n \
        --arg query "$query" \
        --arg user_id "$user_id" \
        --arg outcome "$outcome" \
        '{
            query: $query,
            user_id: $user_id,
            outcome: $outcome,
            enable_graph: true
        }'
}

# Search antipatterns JSON builder
# Usage: mem0_search_antipatterns_json "offset pagination" ["category"] [limit]
mem0_search_antipatterns_json() {
    local query="$1"
    local category="${2:-}"
    local limit="${3:-5}"
    local user_id
    user_id=$(mem0_user_id "best-practices")

    if [[ -n "$category" ]]; then
        jq -n \
            --arg query "$query" \
            --arg user_id "$user_id" \
            --arg category "$category" \
            --argjson limit "$limit" \
            '{
                query: $query,
                user_id: $user_id,
                category: $category,
                outcome: "failed",
                limit: $limit
            }'
    else
        jq -n \
            --arg query "$query" \
            --arg user_id "$user_id" \
            --argjson limit "$limit" \
            '{
                query: $query,
                user_id: $user_id,
                outcome: "failed",
                limit: $limit
            }'
    fi
}

# Search best practices JSON builder
# Usage: mem0_search_best_practices_json "cursor pagination" ["category"]
mem0_search_best_practices_json() {
    local query="$1"
    local category="${2:-}"
    local user_id
    user_id=$(mem0_user_id "best-practices")

    if [[ -n "$category" ]]; then
        jq -n \
            --arg query "$query" \
            --arg user_id "$user_id" \
            --arg category "$category" \
            '{
                query: $query,
                user_id: $user_id,
                category: $category,
                outcome: "success",
                enable_graph: true
            }'
    else
        jq -n \
            --arg query "$query" \
            --arg user_id "$user_id" \
            '{
                query: $query,
                user_id: $user_id,
                outcome: "success",
                enable_graph: true
            }'
    fi
}

# Global search by outcome JSON builder
# Usage: mem0_search_global_by_outcome_json "authentication" "failed"
mem0_search_global_by_outcome_json() {
    local query="$1"
    local outcome="$2"
    local user_id
    user_id=$(mem0_global_user_id "best-practices")

    jq -n \
        --arg query "$query" \
        --arg user_id "$user_id" \
        --arg outcome "$outcome" \
        '{
            query: $query,
            user_id: $user_id,
            outcome: $outcome,
            enable_graph: true
        }'
}

# Check if context directory exists
# Usage: has_context_dir
has_context_dir() {
    local context_dir="${CLAUDE_PROJECT_DIR:-.}/.claude/context"
    [[ -d "$context_dir" ]]
}

# Get context directory path
# Usage: get_context_dir
get_context_dir() {
    echo "${CLAUDE_PROJECT_DIR:-.}/.claude/context"
}

# Validate memory content
# Usage: validate_memory_content "content" [min_length]
validate_memory_content() {
    local content="$1"
    local min_length="${2:-1}"

    if [[ -z "$content" ]]; then
        return 1
    fi

    if [[ ${#content} -lt $min_length ]]; then
        return 1
    fi

    return 0
}

# Check if mem0 is available (mock for tests)
# Usage: is_mem0_available
is_mem0_available() {
    # Check for mem0 config file
    local config_file="$HOME/.mem0/config.json"
    [[ -f "$config_file" ]]
}

# Check for antipattern query builder (used by best practices tests)
# Usage: check_for_antipattern_query "query text"
check_for_antipattern_query() {
    local query="$1"
    local category
    category=$(detect_best_practice_category "$query")
    local user_id
    user_id=$(mem0_user_id "best-practices")

    jq -n \
        --arg query "$query" \
        --arg user_id "$user_id" \
        --arg category "$category" \
        '{
            query: $query,
            user_id: $user_id,
            limit: 5,
            filters: {
                AND: [
                    {"metadata.category": $category},
                    {"metadata.outcome": "failed"}
                ]
            }
        }'
}

# ============================================================================
# SQLITE HELPERS (moved from hooks/_lib/common.sh after TS migration v5.1.0)
# ============================================================================

# Escape single quotes for SQLite
# Usage: sqlite_escape "value"
sqlite_escape() {
    local input="${1:-}"
    # Double all single quotes for SQLite escaping
    # Use sed for reliable cross-platform escaping
    printf '%s' "$input" | sed "s/'/''/g"
}
