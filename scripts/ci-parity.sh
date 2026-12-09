#!/usr/bin/env bash
# CI parity: what a lane runs BEFORE it reports ROLL, so the three classes of "green here, red in CI" that
# cost review rounds are caught on the lane's own machine.
#
#   1. The pull_request event. CI exports GITHUB_EVENT_NAME=pull_request and GITHUB_BASE_REF; a script that
#      branches on them (audit-gate.sh picks its mode from the event and ignores --mode) behaves differently
#      there. #5685 sat on a required-CI red for a round because two fault arms passed with the event
#      unset (run 48349014080). Every command below runs with that event set.
#   2. TMPDIR in three forms: with no trailing slash, with one, and unset. macOS gives a path ending in "/",
#      Linux runners do not, and a script that joins "$TMPDIR/x" passes in one and fails in the other. A
#      hosted runner may not set TMPDIR at all (the repo's own workflows write ${TMPDIR:-/tmp}), which is
#      the third form; that is a belief about the runner, not something this script has observed there.
#      Every command runs once per form, each in a directory of its own.
#   3. CodeQL on the lane's changes. #5679 took two review rounds on js/bad-tag-filter alerts 470 and 471
#      (one regex in a test file). With the CodeQL CLI installed this runs the same default suite and config
#      file as .github/workflows/codeql.yml and fails on a result on a line the lane changed. Without it, it
#      says NOT RUN (never a clean pass) and a proxy lint (scripts/ci-parity/bad-tag-filter.mjs) still checks
#      two message kinds of that one rule on the changed js/ts files. The proxy is not CodeQL, and the CodeQL
#      path has only been run against a stub binary, never against the real CLI.
#
# What "the lane's changes" is: every file that differs from the merge base of --base and HEAD, committed or
# not (staged, unstaged, and untracked files too), and the lines that differ. The lint reads the files as they
# are on disk. A working tree that is not clean is reported, because a ROLL needs the work committed.
#
# Usage:
#   scripts/ci-parity.sh [--root DIR] [--base REF] [--cmd 'COMMAND']... [--files-from FILE]
#                        [--require-codeql] [--list]
#   --root DIR         the repository to check (default: the one holding this script)
#   --base REF         the branch the change goes to (default origin/main); GITHUB_BASE_REF is REF without
#                      the "origin/"
#   --cmd COMMAND      a shell command to run under the three environments; repeat for several. With none,
#                      the lines of scripts/ci-parity/commands.txt in the root (# starts a comment). It runs
#                      under the bash that runs this script ($BASH).
#   --files-from FILE  read the touched files from FILE (one per line) instead of from git; every line of
#                      those files counts as changed
#   --require-codeql   treat a missing CodeQL CLI as CANNOT CHECK (exit 2) instead of NOT RUN (exit 3)
#   --list             print the touched files and exit 0
#
# Exit status (four outcomes that must never be confused):
#   0  every check ran and passed
#   1  at least one check failed (a command, the proxy lint, or a CodeQL result on a changed line)
#   2  the run could not be completed (a usage error, not a git tree, a base that does not resolve, CodeQL
#      asked for and absent, a CodeQL run that errored or returned a report with no CodeQL run in it)
#   3  nothing failed but at least one check could NOT RUN (no CodeQL CLI, or no command to run). Report
#      it in the ROLL line as it is; it is not a pass.
#
# Test seams: CODEQL_BIN names the CodeQL binary (default codeql), CODEQL_CONFIG its config file (default
# .github/codeql/codeql-config.yml in the root, when it exists), so tests/ci/test-ci-parity.sh can feed
# canned reports. PARITY_UNSET lists extra variables to drop from the command environment (default: the
# ORK_* test overrides, so a variable exported in the lane's shell cannot make a command pass for it).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAILED=0
NOTRUN=0

cannot() {
  echo "  ✗ cannot check: $1"
  if [[ "$FAILED" -gt 0 ]]; then
    echo "  RESULT: CANNOT CHECK (exit 2). $FAILED check(s) had already failed above, and nothing here is a pass."
  else
    echo "  RESULT: CANNOT CHECK (exit 2). Nothing here is a pass."
  fi
  exit 2
}
need() { # need OPTION VALUE...: a value that is there and not empty, or a usage error (exit 2)
  [[ $# -ge 2 && -n "$2" ]] || cannot "$1 needs a value"
}

ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BASE="origin/main"
FILES_FROM=""
REQUIRE_CODEQL=0
LIST_ONLY=0
CMDS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --root) need "$@"; ROOT="$(cd "$2" 2> /dev/null && pwd)" || cannot "--root $2 is not a directory"; shift 2 ;;
    --base) need "$@"; BASE="$2"; shift 2 ;;
    --cmd) need "$@"; CMDS+=("$2"); shift 2 ;;
    --files-from) need "$@"; FILES_FROM="$2"; shift 2 ;;
    --require-codeql) REQUIRE_CODEQL=1; shift ;;
    --list) LIST_ONLY=1; shift ;;
    -h|--help) sed -n '2,52p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) cannot "unknown argument: $1" ;;
  esac
done

command -v node > /dev/null 2>&1 || cannot "node is not installed"
git -C "$ROOT" rev-parse --is-inside-work-tree > /dev/null 2>&1 || cannot "$ROOT is not a git work tree"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-ci-parity.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tmp"

# ─── the lane's changes ────────────────────────────────────────────────────
: > "$WORK/touched.txt"
HAVE_LINES=0
UNCOMMITTED=0
if [[ -n "$FILES_FROM" ]]; then
  [[ -r "$FILES_FROM" ]] || cannot "$FILES_FROM is not readable"
  grep -v '^$' "$FILES_FROM" > "$WORK/touched.txt" || true
else
  git -C "$ROOT" rev-parse --verify --quiet "${BASE}^{commit}" > /dev/null 2>&1 \
    || cannot "the base ref '$BASE' does not resolve to a commit in $ROOT (fetch it first)"
  MB="$(git -C "$ROOT" merge-base "$BASE" HEAD 2> /dev/null)" || cannot "no merge base between $BASE and HEAD"
  # Committed and uncommitted changes against the merge base (the working tree is what is compared), NUL
  # delimited and unquoted so an accented or spaced path is read as it is (the #5685 lesson), plus untracked.
  git -c core.quotePath=false -C "$ROOT" diff -z --name-only --diff-filter=ACMR "$MB" > "$WORK/touched-tracked.z" 2> "$WORK/git.err" \
    || cannot "git could not list the files changed since $BASE: $(head -n 1 "$WORK/git.err")"
  git -c core.quotePath=false -C "$ROOT" ls-files -z --others --exclude-standard > "$WORK/touched-untracked.z" 2> "$WORK/git.err" \
    || cannot "git could not list the untracked files: $(head -n 1 "$WORK/git.err")"
  : > "$WORK/changed-lines.tsv"
  while IFS= read -r -d '' f; do
    printf '%s\n' "$f" >> "$WORK/touched.txt"
    # The new-side line ranges of the file's hunks: "path<TAB>first<TAB>last".
    git -C "$ROOT" diff -U0 --no-color --src-prefix=a/ --dst-prefix=b/ "$MB" -- "$f" 2> /dev/null \
      | awk -v f="$f" '/^@@ / { n = split($3, a, ","); s = substr(a[1], 2) + 0; c = (n > 1) ? a[2] + 0 : 1; if (c > 0) printf "%s\t%d\t%d\n", f, s, s + c - 1 }' >> "$WORK/changed-lines.tsv"
  done < "$WORK/touched-tracked.z"
  while IFS= read -r -d '' f; do
    printf '%s\n' "$f" >> "$WORK/touched.txt"
    printf '%s\t1\t999999999\n' "$f" >> "$WORK/changed-lines.tsv"
  done < "$WORK/touched-untracked.z"
  HAVE_LINES=1
  UNCOMMITTED="$(git -C "$ROOT" status --porcelain 2> /dev/null | grep -c . || true)"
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

fail() { echo "  ✗ $1"; FAILED=$((FAILED + 1)); }
ok() { echo "  ✓ $1"; }
notrun() { echo "  ⚠ NOT RUN: $1"; NOTRUN=$((NOTRUN + 1)); }

if [[ "$UNCOMMITTED" -gt 0 ]]; then
  echo "  ⚠ the working tree has $UNCOMMITTED uncommitted path(s): they are included below, and a ROLL needs them committed"
fi

# ─── 1 and 2: the commands, pull_request event, three TMPDIR forms ────────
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
read -r -a unset_names <<< "$UNSET_VARS"
for v in ${unset_names[@]+"${unset_names[@]}"}; do UNSET_ARGS+=(-u "$v"); done
RUN_SHELL="${BASH:-bash}"

# run_one INDEX COMMAND FORM: one run under the CI-like environment, FORM is no-slash, slash or unset, each in
# a directory of its own. Prints one line.
run_one() {
  local idx="$1" cmd="$2" form="$3" log rc=0 t0 t1 dir
  # env takes its options (-u NAME) before the NAME=value pairs: an option after a pair is run as the command.
  local -a env_opts env_pairs
  dir="$WORK/tmp/$idx-$form"
  mkdir -p "$dir"
  env_opts=(${UNSET_ARGS[@]+"${UNSET_ARGS[@]}"})
  env_pairs=(GITHUB_EVENT_NAME=pull_request "GITHUB_BASE_REF=$BASE_SHORT" "GITHUB_HEAD_REF=$HEAD_BRANCH" GITHUB_ACTIONS=true CI=true)
  case "$form" in
    no-slash) env_pairs+=("TMPDIR=$dir") ;;
    slash) env_pairs+=("TMPDIR=$dir/") ;;
    unset) env_opts+=(-u TMPDIR) ;;
  esac
  log="$WORK/cmd.$idx.$form.log"
  t0="$(date +%s)"
  (cd "$ROOT" && env ${env_opts[@]+"${env_opts[@]}"} "${env_pairs[@]}" "$RUN_SHELL" -c "$cmd") > "$log" 2>&1 || rc=$?
  t1="$(date +%s)"
  if [[ "$rc" -eq 0 ]]; then
    ok "command $idx, pull_request event, TMPDIR $form: pass ($((t1 - t0))s)"
  else
    fail "command $idx, pull_request event, TMPDIR $form: exit $rc ($((t1 - t0))s): $cmd"
    # The reason is often far above the last lines (a runner prints its summary last, after every pass).
    # Failure-looking lines first, then the tail; both are cut short so the output stays readable.
    { grep -m 8 -E 'FAIL|✗|not ok|[Ee]rror|[Ff]ailed' "$log" || true; echo '        ... last lines:'; tail -n 6 "$log"; } | sed 's/^/        /'
  fi
}

if [[ "${#CMDS[@]}" -eq 0 ]]; then
  notrun "commands: 0. Pass --cmd 'COMMAND' or add scripts/ci-parity/commands.txt; with no command nothing shows the pull_request event or the TMPDIR forms were exercised"
else
  echo "  commands: ${#CMDS[@]}, each under the pull_request event (GITHUB_EVENT_NAME, GITHUB_BASE_REF=$BASE_SHORT), TMPDIR without a trailing slash, with one, and unset"
  idx=0
  for cmd in "${CMDS[@]}"; do
    idx=$((idx + 1))
    run_one "$idx" "$cmd" "no-slash"
    run_one "$idx" "$cmd" "slash"
    run_one "$idx" "$cmd" "unset"
  done
fi

# ─── 3a: the proxy lint on the touched js/ts files ─────────────────────────
grep -E '\.(js|mjs|cjs|jsx|ts|tsx|mts|cts)$' "$WORK/touched.txt" > "$WORK/touched-js.txt" || true
JS_N="$(grep -c . "$WORK/touched-js.txt" || true)"
if [[ "$JS_N" -eq 0 ]]; then
  echo "  bad-tag-filter proxy: 0 touched js/ts file(s), nothing to read"
else
  lint_args=()
  while IFS= read -r f; do lint_args+=("$f"); done < "$WORK/touched-js.txt"
  lines_arg=()
  [[ "$HAVE_LINES" -eq 1 ]] && lines_arg=(--lines "$WORK/changed-lines.tsv")
  lint_rc=0
  node "$SCRIPT_DIR/ci-parity/bad-tag-filter.mjs" --root "$ROOT" ${lines_arg[@]+"${lines_arg[@]}"} "${lint_args[@]}" > "$WORK/lint.out" 2>&1 || lint_rc=$?
  sed 's/^/    /' "$WORK/lint.out"
  case "$lint_rc" in
    0) ok "bad-tag-filter proxy: no blocking finding in $JS_N touched js/ts file(s)" ;;
    1) fail "bad-tag-filter proxy: a regex CodeQL js/bad-tag-filter would flag, on a line this change touches (see above)" ;;
    *) cannot "the bad-tag-filter proxy could not read its files (exit $lint_rc)" ;;
  esac
fi

# ─── 3b: CodeQL on the lane's changes, when the CLI is there ───────────────
CODEQL="${CODEQL_BIN:-codeql}"
if ! command -v "$CODEQL" > /dev/null 2>&1; then
  if [[ "$REQUIRE_CODEQL" -eq 1 ]]; then
    cannot "--require-codeql was given and $CODEQL is not installed"
  fi
  notrun "codeql: the CodeQL CLI is not installed ($CODEQL not found), so CodeQL's own rules did not run on the $TOUCHED_N touched file(s). The proxy above covers 2 message kinds of 1 rule"
else
  CONFIG="${CODEQL_CONFIG:-$ROOT/.github/codeql/codeql-config.yml}"
  create_args=(--language=javascript-typescript --source-root "$ROOT" --overwrite)
  config_note="no config file"
  if [[ -f "$CONFIG" ]]; then
    create_args+=("--codescanning-config=$CONFIG")
    config_note="config $CONFIG"
  fi
  echo "  codeql: $("$CODEQL" version --format=terse 2> /dev/null || echo unknown version), javascript-typescript, default code-scanning suite as in codeql.yml, $config_note, results kept for changed lines"
  "$CODEQL" database create "$WORK/codeql-db" "${create_args[@]}" \
    > "$WORK/codeql-create.log" 2>&1 || cannot "codeql database create failed: $(tail -n 2 "$WORK/codeql-create.log" | tr '\n' ' ')"
  "$CODEQL" database analyze "$WORK/codeql-db" codeql/javascript-queries:codeql-suites/javascript-code-scanning.qls \
    --format=sarif-latest --output "$WORK/codeql.sarif" > "$WORK/codeql-analyze.log" 2>&1 \
    || cannot "codeql database analyze failed: $(tail -n 2 "$WORK/codeql-analyze.log" | tr '\n' ' ')"
  sarif_lines=()
  [[ "$HAVE_LINES" -eq 1 ]] && sarif_lines=(--lines "$WORK/changed-lines.tsv")
  sarif_rc=0
  node "$SCRIPT_DIR/ci-parity/sarif-touched.mjs" "$WORK/codeql.sarif" "$WORK/touched.txt" ${sarif_lines[@]+"${sarif_lines[@]}"} > "$WORK/sarif.out" 2>&1 || sarif_rc=$?
  sed 's/^/    /' "$WORK/sarif.out"
  case "$sarif_rc" in
    0) ok "codeql: no result on a changed line of the touched files" ;;
    1) fail "codeql: at least one result on a line this change touches (see above)" ;;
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
