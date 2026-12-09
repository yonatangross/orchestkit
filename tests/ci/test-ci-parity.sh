#!/usr/bin/env bash
# Proof for scripts/ci-parity.sh (the check a lane runs before ROLL). Hermetic: scratch git repos, a stub
# in place of the CodeQL CLI (CODEQL_BIN), no network. Every case asserts an exact exit status.
#
#   event       a command that branches on GITHUB_EVENT_NAME (the real audit-gate.sh --print-mode: under
#               pull_request it prints "change" whatever --mode says) passes in the plain environment and
#               must FAIL through ci-parity; the same command with the event pinned must pass
#   tmpdir      a command that fails only with a trailing slash on TMPDIR, and one that fails only without
#   lint        the real regex versions of CodeQL alerts 470 and 471 (#5679) fail, the form on main passes,
#               a RegExp("...") string form fails, a division and an unrelated regex are not read as tags
#   codeql      a stub CLI: a result in a touched file fails, in an untouched file passes, a report from a
#               tool other than CodeQL is cannot-check, a CLI that errors is cannot-check
#   status      no CLI is exit 3, --require-codeql makes it exit 2, no command is exit 3, an unresolved
#               base is exit 2, a clean run with everything present is exit 0
#   paths       an accented path in the diff is listed as it is, not as "caf\303\251/..."
#   lint2       (round 2, Opus HOLD on 20e9a80e) comment and string text with <script> is not a regex, a regex for
#               one specific tag is not a filter, only the lines the lane changed block (uncommitted and untracked
#               files included), a CodeQL result on an unchanged line does not block, the SARIF URI is decoded,
#               CodeQL runs with CI's config and default suite, TMPDIR unset is a third form with a directory
#               per run, usage errors are exit 2, nested commands run under the same bash
# The single-quoted commands passed to --cmd are run later, by ci-parity, in its own environment:
# nothing in this file may expand them.
# shellcheck disable=SC2016
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
P="$REPO_ROOT/scripts/ci-parity.sh"
FX="$SCRIPT_DIR/fixtures/ci-parity"
# shellcheck disable=SC1091
source "$REPO_ROOT/tests/fixtures/git-isolate.sh"

PASS=0
FAIL=0
expect() { # expect LABEL WANT GOT
  if [[ "$3" == "$2" ]]; then echo "  ✓ $1 (exit $3)"; PASS=$((PASS + 1)); else echo "  ✗ $1 (got $3, want $2)"; FAIL=$((FAIL + 1)); fi
}
expect_in() { # expect_in LABEL NEEDLE FILE
  if grep -q -F -- "$2" "$3"; then echo "  ✓ $1"; PASS=$((PASS + 1)); else echo "  ✗ $1 (not found: $2)"; FAIL=$((FAIL + 1)); fi
}

T="$(mktemp -d "${TMPDIR:-/tmp}/ork-ci-parity-test.XXXXXX")"
trap 'rm -rf "$T"' EXIT
git_isolate "$T"
unset GITHUB_EVENT_NAME GITHUB_BASE_REF GITHUB_HEAD_REF ORK_AUDIT_MODE ORK_AUDIT_BASE ORK_COVERAGE_BASE

commit() { git -C "$1" add -A > /dev/null && git -C "$1" -c user.name=t -c user.email=t@example.invalid commit -q -m "$2"; }
EMPTY="$T/empty.txt"; : > "$EMPTY"

# A scratch repo holding the real audit-gate.sh, two commits (so --base HEAD~1 resolves).
R="$T/repo"; mkdir -p "$R/.github/scripts"
cp "$REPO_ROOT/.github/scripts/audit-gate.sh" "$R/.github/scripts/"
git init -q "$R"; commit "$R" base
printf 'x\n' > "$R/touched.txt"; commit "$R" change

# par ARGS...: run ci-parity on the scratch repo, no CodeQL CLI present; prints the exit status.
par() { CODEQL_BIN="$T/no-such-codeql" "$BASH" "$P" --root "$R" --files-from "$EMPTY" "$@" > "$T/out.txt" 2>&1; echo $?; }

echo "== event: the pull_request environment"
MODE_CMD='test "$(bash .github/scripts/audit-gate.sh --mode whole --print-mode)" = whole'
plain_rc=0; (cd "$R" && env -u GITHUB_EVENT_NAME bash -c "$MODE_CMD") > /dev/null 2>&1 || plain_rc=$?
expect "the command passes in the plain environment (the lane's own run)" 0 "$plain_rc"
rc="$(par --cmd "$MODE_CMD")"
expect "the same command fails through ci-parity" 1 "$rc"
expect_in "the failing line names the pull_request event" "pull_request event, TMPDIR no-slash: exit 1" "$T/out.txt"
# The event is pinned INSIDE the substitution: a prefix before test would apply after the substitution ran.
PINNED_CMD='test "$(GITHUB_EVENT_NAME=push bash .github/scripts/audit-gate.sh --mode whole --print-mode)" = whole'
rc="$(par --cmd "$PINNED_CMD")"
expect "with the event pinned inside the command it passes (3: no CodeQL CLI, nothing failed)" 3 "$rc"
expect_in "every run is listed as passing" "command 1, pull_request event, TMPDIR slash: pass" "$T/out.txt"

echo "== output: the reason of a failure is shown even when it is far above the last lines"
EARLY_CMD='printf "FAIL: reason %s\n" $((6 * 7)); for i in $(seq 1 30); do echo "PASS: filler $i"; done; exit 1'
rc="$(par --cmd "$EARLY_CMD")"
expect "a command that fails early and then prints filler fails" 1 "$rc"
# "reason 42" exists only in the command's OUTPUT: the command text says "reason %s", so a match cannot come from the echoed command.
expect_in "  the failure line is in the output, not only the filler tail" "FAIL: reason 42" "$T/out.txt"

echo "== tmpdir: both forms"
rc="$(par --cmd 'case "$TMPDIR" in */) exit 1 ;; esac')"
expect "a command that fails only with a trailing slash fails" 1 "$rc"
expect_in "only the slash form is the failure" "TMPDIR slash: exit 1" "$T/out.txt"
expect_in "the no-slash form still passed" "TMPDIR no-slash: pass" "$T/out.txt"
rc="$(par --cmd 'case "$TMPDIR" in */) ;; *) exit 1 ;; esac')"
expect "a command that fails only without a slash fails" 1 "$rc"
expect_in "only the no-slash form is the failure" "TMPDIR no-slash: exit 1" "$T/out.txt"

echo "== lint: the CodeQL js/bad-tag-filter proxy, on the real regex versions"
lint() { # lint FIXTURE: copy the fixture into the scratch repo as a .ts file and run it as the only touched file
  cp "$FX/$1.fixture" "$R/$1.ts"; printf '%s.ts\n' "$1" > "$T/files.txt"
  CODEQL_BIN="$T/no-such-codeql" "$BASH" "$P" --root "$R" --files-from "$T/files.txt" --cmd true > "$T/out.txt" 2>&1; echo $?
}
rc="$(lint regex-alert-470)"
expect "alert 470 version (no i flag) fails" 1 "$rc"
expect_in "  it says upper case" "does not match upper case <SCRIPT> tags" "$T/out.txt"
rc="$(lint regex-alert-471)"
expect "alert 471 version (end tag closed early) fails" 1 "$rc"
expect_in "  it says script end tags" 'does not match script end tags like </script\t\n bar>' "$T/out.txt"
rc="$(lint regex-fixed)"
expect "the form on main has no finding (3: no CodeQL CLI)" 3 "$rc"
expect_in "  1 script-tag regex was checked, 0 findings (not a vacuous pass)" "1 script-tag regex(es) checked, 0 finding(s)" "$T/out.txt"
rc="$(lint regex-string-form)"
expect "a RegExp string form fails" 1 "$rc"

echo "== codeql: a stub CLI (the report is the only thing the stub decides)"
cat > "$T/stub-codeql" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = version ]; then echo 2.99.0; exit 0; fi
if [ "$1 $2" = "database create" ]; then mkdir -p "$3"; exit 0; fi
if [ "$1 $2" = "database analyze" ]; then
  out=""; while [ $# -gt 0 ]; do if [ "$1" = --output ]; then out="$2"; fi; shift; done
  if [ "${STUB_ANALYZE_FAIL:-0}" = 1 ]; then echo "stub: analyze failed" >&2; exit 3; fi
  cp "$STUB_SARIF" "$out"; exit 0
fi
exit 0
STUB
chmod 755 "$T/stub-codeql"
sarif() { # sarif TOOL URI [LINE]: one result at URI, line 3 unless given
  printf '{"runs":[{"tool":{"driver":{"name":"%s","rules":[{"id":"js/bad-tag-filter"}]}},"results":[{"ruleId":"js/bad-tag-filter","message":{"text":"stub result"},"locations":[{"physicalLocation":{"artifactLocation":{"uri":"%s"},"region":{"startLine":%s}}}]}]}]}\n' "$1" "$2" "${3:-3}"
}
mkdir -p "$R/src"; printf 'export const a = 1;\n' > "$R/src/a.ts"
printf 'src/a.ts\n' > "$T/touched-a.txt"
cq() { # cq SARIF_FILE [env assignments]: run with the stub CLI, src/a.ts touched
  local sf="$1"; shift
  env "$@" STUB_SARIF="$sf" CODEQL_BIN="$T/stub-codeql" "$BASH" "$P" --root "$R" --files-from "$T/touched-a.txt" --cmd true > "$T/out.txt" 2>&1; echo $?
}
sarif CodeQL src/a.ts > "$T/hit.sarif"
sarif CodeQL src/other.ts > "$T/miss.sarif"
printf '{"runs":[{"tool":{"driver":{"name":"CodeQL","rules":[{"id":"r"}]}},"results":[]}]}\n' > "$T/clean.sarif"
sarif SomeOtherTool src/a.ts > "$T/other-tool.sarif"
printf '{"runs":[]}\n' > "$T/no-runs.sarif"
rc="$(cq "$T/hit.sarif")";        expect "a result in a touched file fails" 1 "$rc"
expect_in "  it names the file, line and rule" "src/a.ts:3: js/bad-tag-filter: stub result" "$T/out.txt"
rc="$(cq "$T/miss.sarif")";       expect "a result in an untouched file passes" 0 "$rc"
rc="$(cq "$T/clean.sarif")";      expect "a clean CodeQL report passes" 0 "$rc"
expect_in "  the summary carries the counts (a zero is shown, not hidden)" "0 result(s) in total, 0 in the touched files, 1 rule(s) in the run" "$T/out.txt"
rc="$(cq "$T/other-tool.sarif")"; expect "a report not made by CodeQL is cannot-check" 2 "$rc"
expect_in "  for that reason" "none by CodeQL" "$T/out.txt"
rc="$(cq "$T/no-runs.sarif")";    expect "a report with no run is cannot-check" 2 "$rc"
expect_in "  for that reason" "holds 0 run(s), none by CodeQL" "$T/out.txt"
rc="$(cq "$T/clean.sarif" STUB_ANALYZE_FAIL=1)"; expect "a CLI that errors is cannot-check" 2 "$rc"
expect_in "  for that reason" "codeql database analyze failed" "$T/out.txt"
# the lint must not be what stopped these runs: a stub case that never reached CodeQL proves nothing
expect_in "  and the stub CLI was reached" "codeql: 2.99.0, javascript-typescript" "$T/out.txt"

echo "== status: the four outcomes"
rc="$(par --cmd true)";                          expect "no CodeQL CLI is exit 3, never 0" 3 "$rc"
expect_in "  it says NOT RUN" "NOT RUN: codeql" "$T/out.txt"
rc="$(par --cmd true --require-codeql)";         expect "--require-codeql with no CLI is exit 2" 2 "$rc"
rc="$(par)";                                     expect "no command to run is exit 3" 3 "$rc"
expect_in "  it says commands: 0" "commands: 0" "$T/out.txt"
"$BASH" "$P" --root "$R" --base no-such-ref --cmd true > "$T/out.txt" 2>&1; expect "a base that does not resolve is exit 2" 2 "$?"
rc="$(cq "$T/clean.sarif")";                     expect "everything present and clean is exit 0" 0 "$rc"

echo "== paths: an accented path is read raw"
A="$T/accent"; mkdir -p "$A"; git init -q "$A"; printf 'a\n' > "$A/a.txt"; commit "$A" base
mkdir -p "$A/café"; printf 'b\n' > "$A/café/x.ts"; commit "$A" change
"$BASH" "$P" --root "$A" --base HEAD~1 --list > "$T/list.txt" 2>&1
expect_in "the touched list holds café/x.ts as it is" "café/x.ts" "$T/list.txt"
if grep -q '\\303' "$T/list.txt"; then echo "  ✗ the path came back quoted"; FAIL=$((FAIL + 1)); else echo "  ✓ the path is not quoted"; PASS=$((PASS + 1)); fi


echo "== lint: comments and strings are not regexes, a specific tag is not a filter (Opus MUST)"
rc="$(lint comments-and-strings)"
expect "script-tag text in comments and strings is not read as a regex (3: no CodeQL CLI)" 3 "$rc"
expect_in "  no regex was checked and there is no finding" "0 script-tag regex(es) checked, 0 finding(s)" "$T/out.txt"
rc="$(lint specific-tag)"
expect "a regex for one specific tag, which CodeQL never flagged on main, passes (3)" 3 "$rc"
expect_in "  it was seen and skipped on purpose, not missed" "1 specific-tag regex(es) skipped" "$T/out.txt"

echo "== lines: only the lines the lane changed block; uncommitted and untracked files count (Opus MUST, SHOULD 4)"
DL="$T/lines"; mkdir -p "$DL"; git init -q "$DL"
cp "$FX/regex-alert-470.fixture" "$DL/old.ts"
printf 'export const x = 1;\n' > "$DL/other.ts"
commit "$DL" base
printf 'export const y = 2;\n' >> "$DL/old.ts"; commit "$DL" "edit elsewhere in the file"
dl() { # dl BASE: ci-parity on the lines repo, no CodeQL CLI
  CODEQL_BIN="$T/no-such-codeql" "$BASH" "$P" --root "$DL" --base "$1" --cmd true > "$T/out.txt" 2>&1; echo $?
}
rc="$(dl HEAD~1)"
expect "a bad regex on a line the lane did not touch does not block (3)" 3 "$rc"
expect_in "  it is counted as pre-existing, not hidden" "2 pre-existing not blocking" "$T/out.txt"
printf '%s\n' 'export const z = "x".match(/<script>(.*)<\/script>/g);' >> "$DL/old.ts"; commit "$DL" "add a bad regex"
rc="$(dl HEAD~1)"
expect "a bad regex on a line the lane added blocks (1)" 1 "$rc"
expect_in "  it names the added line, 8" "old.ts:8:" "$T/out.txt"
printf '%s\n' 'export const w = "x".match(/<script>(.*)<\/script>/g);' >> "$DL/other.ts"
rc="$(dl HEAD)"
expect "an uncommitted edit is linted (1)" 1 "$rc"
expect_in "  it names the uncommitted line, other.ts:2" "other.ts:2:" "$T/out.txt"
expect_in "  and the run says the tree is not clean" "uncommitted path(s)" "$T/out.txt"
git -C "$DL" checkout -q -- other.ts
printf '%s\n' 'export const v = "x".match(/<script>(.*)<\/script>/g);' > "$DL/fresh.ts"
rc="$(dl HEAD)"
expect "an untracked file is linted (1)" 1 "$rc"
expect_in "  it names the untracked file" "fresh.ts:1:" "$T/out.txt"
rm -f "$DL/fresh.ts"
rc="$(dl HEAD)"
expect "with nothing changed the run is quiet (3)" 3 "$rc"

echo "== codeql: results on lines the lane did not change do not block; the URI is decoded (Opus SHOULD 2)"
D2="$T/lines2"; mkdir -p "$D2"; git init -q "$D2"
printf 'l1\nl2\nl3\nl4\n' > "$D2/c.ts"; commit "$D2" base
printf 'l5\n' >> "$D2/c.ts"; commit "$D2" "add a line"
cq2() { # cq2 SARIF_FILE: stub CLI on the lines2 repo, base HEAD~1 (only c.ts line 5 is the lane's)
  STUB_SARIF="$1" CODEQL_BIN="$T/stub-codeql" "$BASH" "$P" --root "$D2" --base HEAD~1 --cmd true > "$T/out.txt" 2>&1; echo $?
}
sarif CodeQL c.ts 3 > "$T/c3.sarif"; sarif CodeQL c.ts 5 > "$T/c5.sarif"
rc="$(cq2 "$T/c3.sarif")"
expect "a CodeQL result on an unchanged line of a touched file does not block (0)" 0 "$rc"
expect_in "  it is counted, not hidden" "1 pre-existing, not blocking" "$T/out.txt"
rc="$(cq2 "$T/c5.sarif")"
expect "a CodeQL result on a line the lane added blocks (1)" 1 "$rc"
mkdir -p "$R/src"; printf 'export const s = 1;\n' > "$R/src/my file.ts"; printf 'src/my file.ts\n' > "$T/touched-sp.txt"
sarif CodeQL "src/my%20file.ts" > "$T/enc.sarif"
STUB_SARIF="$T/enc.sarif" CODEQL_BIN="$T/stub-codeql" "$BASH" "$P" --root "$R" --files-from "$T/touched-sp.txt" --cmd true > "$T/out.txt" 2>&1
expect "a result whose SARIF URI is percent-encoded is matched to the raw touched path (1)" 1 "$?"
expect_in "  it prints the decoded path" "src/my file.ts:3:" "$T/out.txt"

echo "== codeql: the same config and suite as CI (Opus SHOULD 1)"
cat > "$T/stub-codeql-log" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_LOG"
exec "$STUB_REAL" "$@"
STUB
chmod 755 "$T/stub-codeql-log"
mkdir -p "$R/.github/codeql"; printf 'name: x\n' > "$R/.github/codeql/codeql-config.yml"
: > "$T/codeql-args.log"
STUB_LOG="$T/codeql-args.log" STUB_REAL="$T/stub-codeql" STUB_SARIF="$T/clean.sarif" CODEQL_BIN="$T/stub-codeql-log" \
  "$BASH" "$P" --root "$R" --files-from "$T/touched-a.txt" --cmd true > "$T/out.txt" 2>&1
# ci-parity resolves its root (cd and pwd), so a TMPDIR that ends in a slash (macOS) does not leave // in the path it passes.
R_RESOLVED="$(cd "$R" && pwd)"
expect_in "database create gets the CI config file" "--codescanning-config=$R_RESOLVED/.github/codeql/codeql-config.yml" "$T/codeql-args.log"
expect_in "analyze runs the default code-scanning suite CI uses" "javascript-code-scanning.qls" "$T/codeql-args.log"
if grep -q "security-and-quality" "$T/codeql-args.log"; then echo "  ✗ the security-and-quality suite CI does not run was used"; FAIL=$((FAIL + 1)); else echo "  ✓ the security-and-quality suite was not used"; PASS=$((PASS + 1)); fi
rm -rf "$R/.github/codeql"

echo "== tmpdir: the third form, unset, and a directory of its own per run (Opus SHOULD 3, NIT 3)"
rc="$(par --cmd '[ -n "${TMPDIR+x}" ] || exit 1')"
expect "a command that fails only when TMPDIR is unset fails" 1 "$rc"
expect_in "  only the unset form is the failure" "TMPDIR unset: exit 1" "$T/out.txt"
expect_in "  the slash form passed" "TMPDIR slash: pass" "$T/out.txt"
rc="$(par --cmd 'd="${TMPDIR:-$PWD}"; [ ! -e "$d/ci-parity-marker" ] && touch "$d/ci-parity-marker"')"
expect "a command that leaves a file in TMPDIR passes under every form (3)" 3 "$rc"
rm -f "$R/ci-parity-marker"

echo "== status: usage errors are exit 2, and a failure is not lost behind a cannot-check (Opus NIT 1, 2)"
"$BASH" "$P" --root "$R" --cmd '' > "$T/out.txt" 2>&1; expect "an empty --cmd is exit 2" 2 "$?"
"$BASH" "$P" --root /nonexistent-ci-parity-dir --cmd true > "$T/out.txt" 2>&1; expect "a missing --root is exit 2" 2 "$?"
"$BASH" "$P" --root "$R" --cmd > "$T/out.txt" 2>&1; expect "--cmd without a value is exit 2" 2 "$?"
rc="$(par --cmd false --require-codeql)"
expect "a failing command with --require-codeql and no CLI is exit 2" 2 "$rc"
expect_in "  the failure already printed is counted in the result line" "check(s) had already failed" "$T/out.txt"

echo "== shell: nested commands run under the bash that runs ci-parity (Opus NIT 5)"
rm -f "$T/inner.txt"
rc="$(par --cmd "printf %s \"\$BASH_VERSION\" > $T/inner.txt")"
expect_in "the command's bash is the bash that ran the test" "$BASH_VERSION" "$T/inner.txt"

echo ""
echo "ci-parity: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
