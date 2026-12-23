#!/usr/bin/env bash
# scripts/ci/ratchet-run.sh
# Run one test command and hold ITS OWN advisory-warning count to ITS OWN line of
# tests/warnings-baselines.txt. Replaces the full-suite re-run that the required
# "Agents & Skills" job used to do only to compare warning counts (about 587 s per
# pull request): every job now checks the category it just ran, from the transcript it
# already produced, so no job runs another job's tests.
#
# Usage: ratchet-run.sh [--advisory] <Category label> <command> [args...]
#
#   <Category label>  the label of tests/run-all-tests.sh (run_dir "<label>" "<dir>"), which is
#                     also the key in tests/warnings-baselines.txt. An unknown label has no line,
#                     and a category without a line fails (fail closed), exactly as in the runner.
#   --advisory        the command may fail without failing this script (the skill-efficiency
#                     scorecard is advisory in the runner too). Its warning count is still held
#                     to its baseline line.
#
# Exit status: the command's own status when it failed (non-advisory); 1 when the command passed
# but the ratchet did not (above its line, below its line, no line, count unreadable, or the Skills
# undercount floor); 0 otherwise.
#
# The counting and the verdict are NOT reimplemented here. The functions are read out of the
# marked blocks of tests/run-all-tests.sh (BEGIN/END warnings-count and warnings-ratchet), the
# same blocks tests/unit/test-count-warnings.sh extracts, so the full local run and every CI job
# share one definition. If the blocks cannot be read, this script fails rather than pass.
#
# Never set ORK_WARNINGS_BASELINES_FILE, ORK_RATCHET_SOURCE or ORK_SKILLS_CATEGORY_MIN_TESTS in a
# workflow: that would let a workflow pick its own baseline, counter or floor. They exist so
# tests/ci/test-ratchet-run.mjs can use fixtures. (RATCHET_BASE_REF and ORK_VITEST_REAL_HOME, the
# overrides of the two checks that came out of the same review, are on the same never-set list in ci.yml.)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
RUNNER="${ORK_RATCHET_SOURCE:-$REPO_ROOT/tests/run-all-tests.sh}"
BASELINES_FILE="${ORK_WARNINGS_BASELINES_FILE:-$REPO_ROOT/tests/warnings-baselines.txt}"

ADVISORY="false"
if [[ "${1:-}" == "--advisory" ]]; then
  ADVISORY="true"
  shift
fi
if [[ $# -lt 2 ]]; then
  echo "Usage: ratchet-run.sh [--advisory] <Category label> <command> [args...]" >&2
  exit 64
fi
LABEL="$1"
shift

scratch() {
  local dir f
  for dir in "${RUNNER_TEMP:-}" "${TMPDIR:-/tmp}" /tmp; do
    [[ -n "$dir" && -d "$dir" ]] || continue
    if f="$(mktemp "${dir%/}/ork-ratchet.XXXXXX" 2>/dev/null)" && [[ -w "$f" ]]; then
      printf '%s' "$f"
      return 0
    fi
  done
  return 1
}

OUT=""
FUNCS=""
trap 'rm -f "$OUT" "$FUNCS"' EXIT
OUT="$(scratch)" || { echo "ratchet-run: cannot create a scratch file; this is not a pass." >&2; exit 1; }
FUNCS="$(scratch)" || { echo "ratchet-run: cannot create a scratch file; this is not a pass." >&2; exit 1; }

sed -n -e '/^# BEGIN warnings-count$/,/^# END warnings-count$/p' \
       -e '/^# BEGIN warnings-ratchet$/,/^# END warnings-ratchet$/p' "$RUNNER" > "$FUNCS"
# shellcheck source=/dev/null
source "$FUNCS"
for fn in count_warnings count_tests_run count_unreadable_warnings ratchet_check category_baseline; do
  if ! declare -F "$fn" >/dev/null; then
    echo "ratchet-run: could not read $fn from $RUNNER; the ratchet cannot run, and that is not a pass." >&2
    exit 1
  fi
done

echo "ratchet-run: category '$LABEL': $*"
cmd_rc=0
# Under pipefail the pipeline status is the command's own (tee does not fail), kept in cmd_rc.
"$@" 2>&1 | tee "$OUT" || cmd_rc=$?

warnings="$(count_warnings "$OUT")"
unreadable="$(count_unreadable_warnings "$OUT")"
tests_run="$(count_tests_run "$OUT")"

ratchet_rc=0
msg=""
if ! baseline="$(category_baseline "$BASELINES_FILE" "$LABEL")"; then
  msg="Warnings ratchet NO BASELINE in category $LABEL: it counted $warnings and tests/warnings-baselines.txt has no '$LABEL=<number>' line. A category without a baseline is not a pass: write the line '$LABEL=$warnings'."
  ratchet_rc=4
elif [[ "$unreadable" -gt 0 ]]; then
  msg="Warnings ratchet UNREADABLE in category $LABEL: $unreadable line(s) name \"Warnings:\" without a number after it. A count that cannot be read is not a pass."
  ratchet_rc=2
else
  msg="$(ratchet_check "$warnings" "$baseline" "$LABEL")" || ratchet_rc=$?
fi

# Undercount floor (row 11, kept for the Skills category): the count only means something if the
# run really looked at the skills. 101 is the number of [RUN] lines CI measured for tests/skills
# (tests/ci/test-discover-tests.mjs pins the same roster). Raise it as tests are added, never lower
# it to quiet a run. ORK_SKILLS_CATEGORY_MIN_TESTS is this floor only; the full local run's floor
# over the whole skills block is the separate ORK_SKILLS_MIN_TESTS in tests/run-all-tests.sh.
if [[ "$LABEL" == "Skills" && $ratchet_rc -eq 0 && $cmd_rc -eq 0 ]]; then
  min_tests="${ORK_SKILLS_CATEGORY_MIN_TESTS:-101}"
  if [[ "$tests_run" -lt "$min_tests" ]]; then
    msg="Skills run floor: only $tests_run tests ran (expected at least $min_tests). The warning count cannot be trusted."
    ratchet_rc=5
  elif [[ "$warnings" -eq 0 ]]; then
    msg="Skills run floor: $tests_run tests ran but 0 warnings were counted. The count is an undercount, not a clean run."
    ratchet_rc=5
  fi
fi

echo "ratchet-run: $LABEL: $msg"
if [[ $ratchet_rc -ne 0 ]]; then
  echo "ratchet-run: $LABEL: RATCHET FAILED (rc $ratchet_rc)"
fi

if [[ $cmd_rc -ne 0 && "$ADVISORY" != "true" ]]; then
  exit "$cmd_rc"
fi
if [[ $ratchet_rc -ne 0 ]]; then
  exit 1
fi
exit 0
