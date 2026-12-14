#!/usr/bin/env bash
# Test: git-read.mjs diff --stage writes the diff for the read-only reviewers (#4677).
#
# A real throwaway repo with two commits. `diff <range> --stage` must write the diff to
# <CLAUDE_JOB_DIR>/review-input/diff.patch (0600, dir 0700) and print only that path;
# without --stage the diff still prints; a missing, relative or unknown job dir is refused
# before git runs; --stage is on diff only; a symlink at the target is never followed.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GIT_READ="$ROOT/src/skills/review-pr/scripts/git-read.mjs"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-git-stage.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

FAILED=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=$((FAILED + 1)); }

REPO="$TMP/repo"
mkdir -p "$REPO" "$TMP/job"
git -C "$REPO" init -q
git -C "$REPO" config user.email t@example.invalid
git -C "$REPO" config user.name t
git -C "$REPO" config commit.gpgsign false
printf 'one\n' > "$REPO/a.txt"
git -C "$REPO" add a.txt
git -C "$REPO" commit -q -m first
printf 'one\ntwo\n' > "$REPO/a.txt"
git -C "$REPO" commit -q -am second
FIRST="$(git -C "$REPO" rev-parse HEAD~1)"
SECOND="$(git -C "$REPO" rev-parse HEAD)"

JOB="$(cd "$TMP/job" && pwd)"
STAGED="$JOB/review-input/diff.patch"

gr() { (cd "$REPO" && env -i PATH="$PATH" HOME="$TMP" "$@" node "$GIT_READ" diff "$FIRST...$SECOND" "${EXTRA[@]}"); }

# control: without --stage the diff prints to stdout and nothing is staged
EXTRA=()
OUT="$(gr CLAUDE_JOB_DIR="$JOB")"
if [[ "$OUT" == *"+two"* ]] && [ ! -e "$STAGED" ]; then
  pass "control: without --stage the diff prints and nothing is staged"
else
  fail "control: out=$OUT staged=$([ -e "$STAGED" ] && echo yes || echo no)"
fi

# stage
EXTRA=(--stage)
set +e
OUT="$(gr CLAUDE_JOB_DIR="$JOB" 2>&1)"
RC=$?
set -e
if [ "$RC" -eq 0 ] && [ "$OUT" = "$STAGED" ] && [ -f "$STAGED" ] && grep -q '^+two$' "$STAGED"; then
  pass "stage: the diff is written to the job dir and only the path is printed"
else
  fail "stage: rc=$RC out=$OUT"
fi
if [ "$(stat -c '%a' "$STAGED" 2>/dev/null || stat -f '%Lp' "$STAGED" 2>/dev/null)" = "600" ] && [ "$(stat -c '%a' "$JOB/review-input" 2>/dev/null || stat -f '%Lp' "$JOB/review-input" 2>/dev/null)" = "700" ]; then
  pass "stage: the file is 0600 and its dir 0700"
else
  fail "stage: modes are not 0600 and 0700"
fi

# refused before git runs
for bad in "relative/dir" "." "$TMP/does-not-exist"; do
  set +e
  OUT="$(gr CLAUDE_JOB_DIR="$bad" 2>&1)"
  RC=$?
  set -e
  if [ "$RC" -eq 2 ] && [[ "$OUT" != *"+two"* ]]; then pass "refused: job dir '${bad:-unset}'"; else fail "refused: job dir '${bad:-unset}' rc=$RC out=$OUT"; fi
done

# no CLAUDE_JOB_DIR (a foreground session): a fresh private dir under the temp dir
mkdir -p "$TMP/tmpd"
for form in unset empty; do
  EXTRA=(--stage)
  set +e
  if [ "$form" = unset ]; then OUT="$(gr TMPDIR="$TMP/tmpd" 2>&1)"; else OUT="$(gr TMPDIR="$TMP/tmpd" CLAUDE_JOB_DIR= 2>&1)"; fi
  RC=$?
  set -e
  FB_DIR="$(dirname "$OUT")"
  case "$OUT" in "$(cd "$TMP/tmpd" && pwd)"/ork-review-input-*/diff.patch) UNDER=yes ;; *) UNDER=no ;; esac
  if [ "$RC" -eq 0 ] && [ "$UNDER" = yes ] && grep -q '^+two$' "$OUT" \
     && [ "$(stat -c '%a' "$OUT" 2>/dev/null || stat -f '%Lp' "$OUT" 2>/dev/null)" = "600" ] && [ "$(stat -c '%a' "$FB_DIR" 2>/dev/null || stat -f '%Lp' "$FB_DIR" 2>/dev/null)" = "700" ]; then
    pass "fallback ($form job dir): a fresh 0700 dir under the temp dir, the file 0600, only the path printed"
  else
    fail "fallback ($form job dir): rc=$RC out=$OUT"
  fi
done

# a symlink at the target is never followed
mkdir -p "$TMP/job2/review-input"
printf 'keep\n' > "$TMP/victim.txt"
ln -s "$TMP/victim.txt" "$TMP/job2/review-input/diff.patch"
set +e
gr CLAUDE_JOB_DIR="$(cd "$TMP/job2" && pwd)" > /dev/null 2>&1
RC=$?
set -e
if [ "$(cat "$TMP/victim.txt")" = "keep" ] && [ "$RC" -ne 0 ]; then
  pass "symlink: the target is refused and the file it points to is untouched"
else
  fail "symlink: rc=$RC victim=$(cat "$TMP/victim.txt")"
fi

# --stage is on diff only
set +e
(cd "$REPO" && env -i PATH="$PATH" HOME="$TMP" CLAUDE_JOB_DIR="$JOB" node "$GIT_READ" log --stage > /dev/null 2>&1)
RC=$?
set -e
if [ "$RC" -eq 2 ]; then pass "refused: --stage is on diff only"; else fail "refused: log --stage rc=$RC"; fi

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED failure(s)"
  exit 1
fi
echo "all passed"
