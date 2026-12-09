#!/usr/bin/env bash
# CI parity: what a lane runs BEFORE it reports ROLL, so the three classes of "green here, red in CI" that
# cost review rounds are caught on the lane's own machine.
#
#   1. The pull_request event. CI exports GITHUB_EVENT_NAME=pull_request and GITHUB_BASE_REF; a script that
#      branches on them (audit-gate.sh picks its mode from the event and ignores --mode) behaves differently
#      there. #5685 sat on a required-CI red for a round because two fault arms passed with the event
#      unset (run 48349014080). Every command below runs with that event set.
#   2. TMPDIR with and without a trailing slash. macOS gives a path ending in "/", Linux runners do not, and
#      a test that joins "$TMPDIR/x" or compares paths passes in one and fails in the other. Every command
#      runs once with each form.
#   3. CodeQL on the touched files. #5679 took two review rounds on js/bad-tag-filter alerts 470 and 471
#      (one regex in a test file). With the CodeQL CLI installed this runs the javascript-typescript
#      security-and-quality suite and fails on a result in a touched file. Without it, it says NOT RUN
#      (never a clean pass) and a proxy lint (scripts/ci-parity/bad-tag-filter.mjs) still checks the two
#      message kinds of that rule on the touched js/ts files. The proxy is not CodeQL.
#
# Usage:
#   scripts/ci-parity.sh [--root DIR] [--base REF] [--cmd 'COMMAND']... [--files-from FILE]
#                        [--require-codeql] [--list]
#   --root DIR         the repository to check (default: the one holding this script)
#   --base REF         the branch the change goes to (default origin/main); the touched files are
#                      git diff REF...HEAD, and GITHUB_BASE_REF is REF without the "origin/"
#   --cmd COMMAND      a shell command to run under both environments; repeat for several. With none,
#                      the lines of scripts/ci-parity/commands.txt in the root (# starts a comment)
#   --files-from FILE  read the touched files from FILE (one per line) instead of from git
#   --require-codeql   treat a missing CodeQL CLI as CANNOT CHECK (exit 2) instead of NOT RUN (exit 3)
#   --list             print the touched files and exit 0
#
# Exit status (four outcomes that must never be confused):
#   0  every check ran and passed
#   1  at least one check failed (a command, the proxy lint or a CodeQL result in a touched file)
#   2  the run could not be completed (not a git tree, a base that does not resolve, CodeQL asked for and
#      absent, a CodeQL run that errored or returned a report with no CodeQL run in it)
#   3  nothing failed but at least one check could NOT RUN (no CodeQL CLI, or no command to run). Report
#      it in the ROLL line as it is; it is not a pass.
#
# Test seams: CODEQL_BIN names the CodeQL binary (default codeql), so tests/ci/test-ci-parity.sh can feed
# canned reports. PARITY_UNSET lists extra variables to drop from the command environment (default: the
# ORK_* test overrides, so a variable exported in the lane's shell cannot make a command pass for it).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BASE="origin/main"
FILES_FROM=""
REQUIRE_CODEQL=0
LIST_ONLY=0
CMDS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --root) ROOT="$(cd "${2:?--root needs a directory}" && pwd)"; shift 2 ;;
    --base) BASE="${2:?--base needs a ref}"; shift 2 ;;
    --cmd) CMDS+=("${2:?--cmd needs a command}"); shift 2 ;;
    --files-from) FILES_FROM="${2:?--files-from needs a file}"; shift 2 ;;
    --require-codeql) REQUIRE_CODEQL=1; shift ;;
    --list) LIST_ONLY=1; shift ;;
    -h|--help) sed -n '2,42p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "ci-parity: unknown argument: $1" >&2; exit 2 ;;
  esac
done

cannot() { echo "  ✗ cannot check: $1"; echo "  RESULT: CANNOT CHECK (exit 2). Nothing here is a pass."; exit 2; }

command -v node > /dev/null 2>&1 || cannot "node is not installed"
git -C "$ROOT" rev-parse --is-inside-work-tree > /dev/null 2>&1 || cannot "$ROOT is not a git work tree"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-ci-parity.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tmp"

# ─── the touched files ─────────────────────────────────────────────────────
: > "$WORK/touched.txt"
if [[ -n "$FILES_FROM" ]]; then
  [[ -r "$FILES_FROM" ]] || cannot "$FILES_FROM is not readable"
  grep -v '^$' "$FILES_FROM" > "$WORK/touched.txt" || true
else
  git -C "$ROOT" rev-parse --verify --quiet "${BASE}^{commit}" > /dev/null 2>&1 \
    || cannot "the base ref '$BASE' does not resolve to a commit in $ROOT (fetch it first)"
  # NUL-delimited and unquoted, so an accented or spaced path is read as it is (the #5685 lesson).
  git -c core.quotePath=false -C "$ROOT" diff -z --name-only --diff-filter=ACMR "${BASE}...HEAD" > "$WORK/touched.z" 2> "$WORK/git.err" \
    || cannot "git could not list the files changed since $BASE: $(head -n 1 "$WORK/git.err")"
  while IFS= read -r -d '' f; do
    printf '%s\n' "$f" >> "$WORK/touched.txt"
  done < "$WORK/touched.z"
fi
TOUCHED_N="$(grep -c . "$WORK/touched.txt" || true)"

if [[ "$LIST_ONLY" -eq 1 ]]; then
  cat "$WORK/touched.txt"
  exit 0
fi

echo "════════════════════════════════════════════════════════════════"
echo "  CI parity: $ROOT"
echo "  base $BASE, $TOUCHED_N touched file(s)"
echo "════════════════════════════════════════════════════════════════"

FAILED=0
NOTRUN=0
fail() { echo "  ✗ $1"; FAILED=$((FAILED + 1)); }
ok() { echo "  ✓ $1"; }
notrun() { echo "  ⚠ NOT RUN: $1"; NOTRUN=$((NOTRUN + 1)); }

# ─── 1 and 2: the commands, pull_request event, both TMPDIR forms ─────────
if [[ "${#CMDS[@]}" -eq 0 && -f "$ROOT/scripts/ci-parity/commands.txt" ]]; then
  while IFS= read -r line; do
    case "$line" in ''|'#'*) continue ;; esac
    CMDS+=("$line")
  done < "$ROOT/scripts/ci-parity/commands.txt"
fi

BASE_SHORT="${BASE#origin/}"
HEAD_BRANCH="$(git -C "$ROOT" branch --show-current 2> /dev/null || true)"
UNSET_VARS="${PARITY_UNSET:-ORK_AUDIT_MODE ORK_AUDIT_BASE ORK_COVERAGE_BASE}"
UNSET_ARGS=()
for v in $UNSET_VARS; do UNSET_ARGS+=(-u "$v"); done

# run_one INDEX COMMAND LABEL TMPDIR_VALUE: one run under the CI-like environment. Prints one line.
run_one() {
  local idx="$1" cmd="$2" label="$3" tmpval="$4" log rc=0 t0 t1
  log="$WORK/cmd.$idx.$label.log"
  t0="$(date +%s)"
  (cd "$ROOT" && env ${UNSET_ARGS[@]+"${UNSET_ARGS[@]}"} \
    GITHUB_EVENT_NAME=pull_request "GITHUB_BASE_REF=$BASE_SHORT" "GITHUB_HEAD_REF=$HEAD_BRANCH" \
    GITHUB_ACTIONS=true CI=true "TMPDIR=$tmpval" bash -c "$cmd") > "$log" 2>&1 || rc=$?
  t1="$(date +%s)"
  if [[ "$rc" -eq 0 ]]; then
    ok "command $idx, pull_request event, TMPDIR $label: pass ($((t1 - t0))s)"
  else
    fail "command $idx, pull_request event, TMPDIR $label: exit $rc ($((t1 - t0))s): $cmd"
    # The reason is often far above the last lines (a runner prints its summary last, after every pass).
    # Failure-looking lines first, then the tail; both are cut short so the output stays readable.
    { grep -m 8 -E 'FAIL|✗|not ok|[Ee]rror|[Ff]ailed' "$log" || true; echo '        ... last lines:'; tail -n 6 "$log"; } | sed 's/^/        /'
  fi
}

if [[ "${#CMDS[@]}" -eq 0 ]]; then
  notrun "commands: 0. Pass --cmd 'COMMAND' or add scripts/ci-parity/commands.txt; with no command nothing shows the pull_request event or the TMPDIR forms were exercised"
else
  echo "  commands: ${#CMDS[@]}, each under the pull_request event (GITHUB_EVENT_NAME, GITHUB_BASE_REF=$BASE_SHORT), TMPDIR without and with a trailing slash"
  idx=0
  for cmd in "${CMDS[@]}"; do
    idx=$((idx + 1))
    run_one "$idx" "$cmd" "no-slash" "$WORK/tmp"
    run_one "$idx" "$cmd" "slash" "$WORK/tmp/"
  done
fi

# ─── 3a: the proxy lint on the touched js/ts files ─────────────────────────
grep -E '\.(js|mjs|cjs|jsx|ts|tsx|mts|cts)$' "$WORK/touched.txt" > "$WORK/touched-js.txt" || true
JS_N="$(grep -c . "$WORK/touched-js.txt" || true)"
if [[ "$JS_N" -eq 0 ]]; then
  echo "  bad-tag-filter proxy: 0 touched js/ts file(s), nothing to read"
else
  mapfile_args=()
  while IFS= read -r f; do mapfile_args+=("$f"); done < "$WORK/touched-js.txt"
  lint_rc=0
  node "$SCRIPT_DIR/ci-parity/bad-tag-filter.mjs" --root "$ROOT" "${mapfile_args[@]}" > "$WORK/lint.out" 2>&1 || lint_rc=$?
  sed 's/^/    /' "$WORK/lint.out"
  case "$lint_rc" in
    0) ok "bad-tag-filter proxy: no finding in $JS_N touched js/ts file(s)" ;;
    1) fail "bad-tag-filter proxy: a regex CodeQL js/bad-tag-filter would flag (see above)" ;;
    *) cannot "the bad-tag-filter proxy could not read its files (exit $lint_rc)" ;;
  esac
fi

# ─── 3b: CodeQL on the touched files, when the CLI is there ────────────────
CODEQL="${CODEQL_BIN:-codeql}"
if ! command -v "$CODEQL" > /dev/null 2>&1; then
  if [[ "$REQUIRE_CODEQL" -eq 1 ]]; then
    cannot "--require-codeql was given and $CODEQL is not installed"
  fi
  notrun "codeql: the CodeQL CLI is not installed ($CODEQL not found), so CodeQL's own rules did not run on the $TOUCHED_N touched file(s). The proxy above covers 2 message kinds of 1 rule"
else
  echo "  codeql: $("$CODEQL" version --format=terse 2> /dev/null || echo unknown version), javascript-typescript, security-and-quality, results kept for touched files only"
  "$CODEQL" database create "$WORK/codeql-db" --language=javascript-typescript --source-root "$ROOT" --overwrite \
    > "$WORK/codeql-create.log" 2>&1 || cannot "codeql database create failed: $(tail -n 2 "$WORK/codeql-create.log" | tr '\n' ' ')"
  "$CODEQL" database analyze "$WORK/codeql-db" codeql/javascript-queries:codeql-suites/javascript-security-and-quality.qls \
    --format=sarif-latest --output "$WORK/codeql.sarif" > "$WORK/codeql-analyze.log" 2>&1 \
    || cannot "codeql database analyze failed: $(tail -n 2 "$WORK/codeql-analyze.log" | tr '\n' ' ')"
  sarif_rc=0
  node "$SCRIPT_DIR/ci-parity/sarif-touched.mjs" "$WORK/codeql.sarif" "$WORK/touched.txt" > "$WORK/sarif.out" 2>&1 || sarif_rc=$?
  sed 's/^/    /' "$WORK/sarif.out"
  case "$sarif_rc" in
    0) ok "codeql: no result in the touched files" ;;
    1) fail "codeql: at least one result in a touched file (see above)" ;;
    *) cannot "the CodeQL report could not be read or holds no CodeQL run (exit $sarif_rc)" ;;
  esac
fi

echo ""
echo "  $FAILED failed, $NOTRUN not run"
if [[ "$FAILED" -gt 0 ]]; then
  echo "  RESULT: PARITY FAILED (exit 1). Fix it before ROLL."
  exit 1
fi
if [[ "$NOTRUN" -gt 0 ]]; then
  echo "  RESULT: PASSED WITH CHECKS NOT RUN (exit 3). Say so in the ROLL line; this is not a full pass."
  exit 3
fi
echo "  RESULT: parity holds (exit 0)."
exit 0
