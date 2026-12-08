#!/usr/bin/env bash
# Tests for scripts/ci/check-private-names.py.
# A made-up word stands in for a private name; its digest is made here, in the test,
# and never stored. The shipped digest file is only checked for being non-empty and
# for not matching the dummy word (a negative control).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECK="$ROOT/scripts/ci/check-private-names.py"
REAL_HASHES="$ROOT/scripts/ci/private-names.sha256"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  PASS: %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL: %s\n' "$1"; }

WORD="zzyzxquux"
DIGEST="$(printf '%s' "$WORD" | shasum -a 256 | cut -d' ' -f1)"
OTHER="$(printf '%s' "qqplugh" | shasum -a 256 | cut -d' ' -f1)"
printf '# test digests\n%s\n' "$DIGEST" > "$TMP/hashes"
printf '# other word only\n%s\n' "$OTHER" > "$TMP/other-hashes"
: > "$TMP/empty-hashes"

G=(git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null)
REPO="$TMP/repo"
mkdir "$REPO"
"${G[@]}" -C "$REPO" init -q -b main
printf 'one\ntwo\n' > "$REPO/keep.txt"
printf 'before %s after\n' "$WORD" > "$REPO/old.txt"
"${G[@]}" -C "$REPO" add -A
"${G[@]}" -C "$REPO" commit -qm base

# run <hashes> [extra args]: print "<rc>|<stdout>" for HEAD against main.
run() {
  local hashes="$1" rc=0 out
  shift
  out="$(cd "$REPO" && python3 "$CHECK" --base main --hashes "$hashes" "$@" 2> "$TMP/err")" || rc=$?
  printf '%s|%s' "$rc" "$out"
}

# change <file> <content>: a fresh branch from main with one changed file.
change() {
  "${G[@]}" -C "$REPO" checkout -q main
  "${G[@]}" -C "$REPO" checkout -q -B work
  mkdir -p "$(dirname "$REPO/$1")"
  printf '%b' "$2" > "$REPO/$1"
  "${G[@]}" -C "$REPO" add -A
  "${G[@]}" -C "$REPO" commit -qm change
}

expect() {
  local label="$1" want="$2" got="$3"
  if [[ "$got" == "$want" ]]; then ok "$label"; else bad "$label: wanted '$want', got '$got'"; fi
}

# 0. The shipped list is not empty, and the dummy word is not in it (negative control).
if grep -Eq '^[0-9a-f]{64}$' "$REAL_HASHES"; then ok "the shipped digest file holds at least one digest"; else bad "the shipped digest file is empty"; fi
if grep -q "$DIGEST" "$REAL_HASHES"; then bad "the dummy word is in the shipped list"; else ok "the dummy word is not in the shipped list"; fi

# 1. Clean change.
change new.txt 'nothing to see\n'
expect "a clean change passes" "0|" "$(run "$TMP/hashes" --title 'fix a thing' --branch 'fix/a-thing')"

# 2. A hit in an added line, reported by place only.
change new.txt "line one\nuses $WORD here\n"
got="$(run "$TMP/hashes")"
expect "an added line with the word fails, place only" "1|a private name was found at new.txt:2" "$got"
if [[ "$got" == *"$WORD"* ]]; then bad "the output repeats the word"; else ok "the output never repeats the word"; fi

# 3. Spellings.
for spelling in "Zzyzxquux" "ZZYZXQUUX" "zzyzxquux-lite" "ZzyzxquuxLite" "my_zzyzxquux_name" "x.zzyzxquux.y"; do
  change new.txt "a $spelling b\n"
  expect "spelling '$spelling' is caught" "1|a private name was found at new.txt:1" "$(run "$TMP/hashes")"
done

# 4. Not a word of its own: embedded in a longer word, or inside a long run (a hash).
change new.txt 'a zzyzxquuxes b\n'
expect "a longer word that only contains it passes" "0|" "$(run "$TMP/hashes")"
change new.txt "sha512-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa${WORD}bbbbbbbbbbbbbbbbbbbb==\n"
expect "a long run (a hash) containing it passes" "0|" "$(run "$TMP/hashes")"

# 5. Only what a PR adds counts: a removed line and untouched context do not.
change old.txt 'rewritten\n'
expect "a removed line with the word passes" "0|" "$(run "$TMP/hashes")"

# 6. An added path.
change "dir/${WORD}-notes.md" 'clean text\n'
expect "an added path with the word fails" "1|a private name was found at dir/${WORD}-notes.md:0" "$(run "$TMP/hashes")"

# 7. Title and branch.
change new.txt 'clean\n'
expect "the PR title is checked" "1|a private name was found at pr-title:1" "$(run "$TMP/hashes" --title "rename ${WORD} jobs")"
expect "the branch name is checked" "1|a private name was found at branch-name:1" "$(run "$TMP/hashes" --branch "ci/${WORD}-lite")"

# 8. Negative control: the same hit with a list that does not hold the word.
change new.txt "uses $WORD here\n"
expect "a list without the word passes the same change" "0|" "$(run "$TMP/other-hashes")"

# 9. Fail closed: no digests, a missing file, a base that does not exist.
expect "an empty digest list could not run" "2|" "$(run "$TMP/empty-hashes")"
expect "a missing digest file could not run" "2|" "$(run "$TMP/no-such-file")"
rc=0
(cd "$REPO" && python3 "$CHECK" --base no-such-ref --hashes "$TMP/hashes" > "$TMP/out" 2> "$TMP/err") || rc=$?
if [[ "$rc" -eq 2 && ! -s "$TMP/out" ]]; then ok "an unknown base could not run"; else bad "unknown base: rc=$rc"; fi

printf '\nResults: %d passed, %d failed\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
