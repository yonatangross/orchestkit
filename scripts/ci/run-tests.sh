#!/usr/bin/env bash
# scripts/ci/run-tests.sh
# Dynamic test discovery and execution
#
# Usage: run-tests.sh <test-dir> [--verbose]
#
# Discovers and runs all test-*.sh and test-*.mjs scripts in the specified
# directory. Returns non-zero exit code if any tests fail.
# (.mjs support added 2026-07-18: test-skill-activation-channels.mjs was
# silently skipped by the old test-*.sh-only glob, leaving the islands gate
# dead in CI while npm run test:manifests ran it locally.)

set -euo pipefail

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Every test file runs in its own temp folder, removed when the file ends or is stopped.
OWN_TEMP="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/in-own-temp.mjs"

# Stopped: pass the signal to the test that runs, wait until its folder is gone, and only then end
# by the same signal. Whoever stops this run may send KILL as soon as this process has ended.
TEST_PID=""
stop_run() {
  trap - "$1"
  if [[ -n "$TEST_PID" ]]; then
    # silent: best-effort; a signal to the whole group may have ended it already
    kill -s "$1" "$TEST_PID" 2>/dev/null || true
    wait "$TEST_PID" || true
  fi
  kill -s "$1" "$$"
}
trap 'stop_run TERM' TERM
trap 'stop_run INT' INT
trap 'stop_run HUP' HUP

# Configuration
TEST_DIR="${1:?Usage: run-tests.sh <test-dir> [--verbose]}"
VERBOSE=false
PATTERN="test-*.sh"
CI_SHARD=0

# Parse optional arguments
shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --verbose)
      VERBOSE=true
      shift
      ;;
    --ci-shard)
      # Only shard 1 runs the named deletion check. Reject a missing step
      # or unexpected outcome before excluding its file from discovery.
      case "$TEST_DIR:${2:-}:${3:-}" in
        tests/ci:1:success|tests/ci:2:skipped) CI_SHARD="$2" ;;
        *) echo "Invalid CI shard or pinned gates outcome" >&2; exit 1 ;;
      esac
      shift 3
      ;;
    --pattern)
      PATTERN="${2:-test-*.sh}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1"
      exit 1
      ;;
  esac
done

# Validate test directory exists
if [[ ! -d "$TEST_DIR" ]]; then
  echo -e "${RED}ERROR: Test directory not found: $TEST_DIR${NC}"
  exit 1
fi

# Discover all test scripts (POSIX-compatible, works on macOS bash 3.2).
# Default discovery covers shell AND node tests; an explicit --pattern
# narrows to exactly that pattern, preserving the old behavior.
TEST_FILES=()
if [[ "$PATTERN" == "test-*.sh" ]]; then
  # Both CI shards need the same order. Keep the test processes in their original locale.
  FOUND="$(find "$TEST_DIR" \( -name "test-*.sh" -o -name "test-*.mjs" \) -type f | LC_ALL=C sort)"
else
  FOUND="$(find "$TEST_DIR" -name "$PATTERN" -type f | sort)"
fi
# Fed by process substitution, NOT `<<< "$FOUND"`.
#
# bash 5.3 backs a here-string with a pipe instead of a temp file and writes it
# from the current shell before the loop starts reading. macOS PIPE_BUF is 512
# bytes, so the write blocks forever once $FOUND exceeds that and nothing has
# drained it yet. tests/indexes is 543 bytes of absolute paths — six files —
# which is why the whole local gate hung there with no output and no timeout.
#
# That makes the failure a function of how long the checkout path is and how
# many tests a directory holds: it appears when someone adds a test or clones
# somewhere deeper, and it never reproduces on CI's bash. Process substitution
# forks the writer, so there is no shared buffer to fill. Fine on bash 3.2 too.
shard_index=0
while IFS= read -r file; do
  if [[ "$CI_SHARD" != 0 ]]; then
    [[ "$file" == tests/ci/test-pinned-gates.mjs ]] && continue
    # Alternate paths from the same sorted checkout on both runners.
    shard_index=$((shard_index + 1))
    (( (shard_index - 1) % 2 + 1 == CI_SHARD )) || continue
  fi
  [[ -n "$file" ]] && TEST_FILES+=("$file")
done < <(printf '%s\n' "$FOUND")

# Zero discovered tests is a FAILURE, not a warning. Every ci.yml job calls
# this engine on a directory and treats exit 0 as "that directory's gates
# passed". A directory that exists but matches nothing (a rename sweep that
# drops the test- prefix, a moved roster, a pattern typo) used to exit 0 here
# and read as green for a suite that never ran. That is the #3933 shape: an
# empty result byte-identical to a passing one. Measured 2026-09-06: every
# directory this engine is pointed at holds at least one test file, so no
# caller depends on the old exit 0.
if [[ ${#TEST_FILES[@]} -eq 0 ]]; then
  echo -e "${RED}ERROR: No tests found matching '$PATTERN' in $TEST_DIR${NC}"
  echo -e "${RED}       A gate with nothing to run is not a passing gate. Add a test or drop the directory from the roster.${NC}"
  exit 1
fi

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}  Test Runner - Dynamic Discovery${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""
echo -e "Directory: ${GREEN}$TEST_DIR${NC}"
echo -e "Pattern: ${GREEN}$PATTERN${NC}"
echo -e "Tests discovered: ${GREEN}${#TEST_FILES[@]}${NC}"
echo ""

# Track results
PASSED=0
FAILED=0
FAILED_TESTS=()
START_TIME=$(date +%s)

# Function to run a single test
run_test() {
  local test_file="$1"
  local test_name
  # Label by PATH, not basename (#4050).
  #
  # Three different files are named test-fault-arms.sh (tests/ci, tests/manifests,
  # tests/plugins) and Manifests & Schemas used to run all three directories. With
  # a basename label the job log carries three identical `[RUN] test-fault-arms.sh`
  # lines from three different files with three different gate lists, and the
  # failure summary below names one of them without saying which.
  #
  # That is not cosmetic. Triaging a real review block, a first-match grep on the
  # job log found the tests/manifests one PASSING in 1s, its gate list did not
  # contain the failing gate, and the obvious conclusion was that the gate had not
  # run at all. The actual failure was the tests/ci one, 11s later in the same log.
  # First-match reads green while a different file of the same name is red.
  #
  # The path is already in hand; discarding it is what creates the ambiguity.
  test_name="$test_file"

  echo -e "${BLUE}[RUN]${NC} $test_name"

  local runner=bash
  [[ "$test_file" == *.mjs ]] && runner=node

  # Ensure shell tests are executable. Deliberately NOT done for .mjs: they
  # are invoked as `node <file>`, which never consults the exec bit, so the
  # chmod only flipped their tracked mode 644 -> 755 and left the working
  # tree dirty after every local suite run. Since #3235 made the local runner
  # glob these directories too, that churn started showing up on every
  # developer machine (test-docs-site-drift.mjs discarded three times in two
  # days) and is exactly the kind of noise that trains people to ignore
  # `git status`.
  if [[ "$runner" == "bash" && ! -x "$test_file" ]]; then
    chmod +x "$test_file" 2>/dev/null || true  # silent: best-effort — a read-only checkout still runs via `bash <file>`
  fi

  # Run the test
  local test_start
  test_start=$(date +%s)
  local exit_code=0

  if [[ "$VERBOSE" == "true" ]]; then
    node "$OWN_TEMP" "$runner" "$test_file" <&0 &
  else
    node "$OWN_TEMP" "$runner" "$test_file" <&0 > /dev/null 2>&1 &
  fi
  # In the background, so that a signal is handled at once and not after the test.
  TEST_PID=$!
  wait "$TEST_PID" || exit_code=$?
  TEST_PID=""

  local test_end
  test_end=$(date +%s)
  local duration=$((test_end - test_start))

  if [[ $exit_code -eq 0 ]]; then
    echo -e "${GREEN}[PASS]${NC} $test_name (${duration}s)"
    return 0
  else
    echo -e "${RED}[FAIL]${NC} $test_name (${duration}s) - exit code: $exit_code"
    return 1
  fi
}

# Run tests sequentially
for test_file in "${TEST_FILES[@]}"; do
  if run_test "$test_file"; then
    PASSED=$((PASSED + 1))
  else
    FAILED=$((FAILED + 1))
    # Path, not basename: the summary is what a reader sees first, and it has to
    # say WHICH file failed when several share a name (#4050).
    FAILED_TESTS+=("$test_file")
  fi
done

END_TIME=$(date +%s)
TOTAL_DURATION=$((END_TIME - START_TIME))

# Print summary
echo ""
echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}  Test Summary${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""
echo -e "Total tests: ${#TEST_FILES[@]}"
echo -e "Passed: ${GREEN}$PASSED${NC}"
echo -e "Failed: ${RED}$FAILED${NC}"
echo -e "Duration: ${TOTAL_DURATION}s"

if [[ $FAILED -gt 0 ]]; then
  echo ""
  echo -e "${RED}Failed tests:${NC}"
  for test_name in "${FAILED_TESTS[@]}"; do
    echo -e "  - $test_name"
  done
  echo ""
  exit 1
fi

echo ""
echo -e "${GREEN}All tests passed!${NC}"
exit 0
