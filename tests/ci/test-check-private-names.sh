#!/usr/bin/env bash
# Tests for scripts/ci/check-private-names.py and .github/workflows/private-names.yml.
# A made-up word stands in for a private name; its digest is made here, in the test,
# and never stored. The shipped digest file is only checked for being non-empty and
# for not matching the dummy word (a negative control).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECK="$ROOT/scripts/ci/check-private-names.py"
WORKFLOW="$ROOT/.github/workflows/private-names.yml"
REAL_HASHES="$ROOT/scripts/ci/private-names.sha256"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/private-names.XXXXXX")"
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
printf 'clean body\nsecond line\n' > "$TMP/body-clean"
printf 'clean body\nsays %s here\n' "$WORD" > "$TMP/body-hit"

G=(git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null)
REPO="$TMP/repo"
mkdir "$REPO"
"${G[@]}" -C "$REPO" init -q -b main
printf 'one\ntwo\n' > "$REPO/keep.txt"
printf 'before %s after\n' "$WORD" > "$REPO/old.txt"
printf 'moved\n' > "$REPO/mv.txt"
"${G[@]}" -C "$REPO" add -A
"${G[@]}" -C "$REPO" commit -qm base

# run <hashes> [extra args]: print "<rc>|<stdout>" for branch work against main.
run() {
  local hashes="$1" rc=0 out
  shift
  out="$(python3 "$CHECK" --repo "$REPO" --base main --head work --hashes "$hashes" "$@" 2> "$TMP/err")" || rc=$?
  printf '%s|%s' "$rc" "$out"
}

# fresh <message>: a new branch "work" from main, ready for changes. commit <message> ends it.
fresh() {
  "${G[@]}" -C "$REPO" checkout -q main
  "${G[@]}" -C "$REPO" checkout -q -B work
}
commit() {
  "${G[@]}" -C "$REPO" add -A
  "${G[@]}" -C "$REPO" commit -q --allow-empty -m "$1"
}
# change <file> <content>: one changed file on a fresh branch.
change() {
  fresh
  mkdir -p "$(dirname "$REPO/$1")"
  printf '%b' "$2" > "$REPO/$1"
  commit "${3:-change}"
}

expect() {
  local label="$1" want="$2" got="$3"
  if [[ "$got" == "$want" ]]; then ok "$label"; else bad "$label: wanted '$want', got '$got'"; fi
}
expect_no_word() {
  local label="$1" got="$2"
  if [[ "$got" == *"$WORD"* ]]; then bad "$label: the output repeats the word"; else ok "$label: the output never repeats the word"; fi
}

# 0. The shipped list is not empty, and the dummy word is not in it (negative control).
if grep -Eq '^[0-9a-f]{64}$' "$REAL_HASHES"; then ok "the shipped digest file holds at least one digest"; else bad "the shipped digest file is empty"; fi
if grep -q "$DIGEST" "$REAL_HASHES"; then bad "the dummy word is in the shipped list"; else ok "the dummy word is not in the shipped list"; fi

# 1. Clean change.
change new.txt 'nothing to see\n'
expect "a clean change passes" "0|" "$(run "$TMP/hashes" --title 'fix a thing' --branch 'fix/a-thing' --body-file "$TMP/body-clean")"

# 2. A hit in an added line, reported by place only.
change new.txt "line one\nuses $WORD here\n"
got="$(run "$TMP/hashes")"
expect "an added line with the word fails, place only" "1|a private name was found at file #1:2" "$got"
expect_no_word "added line" "$got"

# 3. Spellings, including the invisible and wide forms.
for spelling in "Zzyzxquux" "ZZYZXQUUX" "zzyzxquux-lite" "ZzyzxquuxLite" "my_zzyzxquux_name" "x.zzyzxquux.y" \
  "ｚｚｙｚｘｑｕｕｘ" "zzyz‍xquux" "zzyz­xquux"; do
  change new.txt "a $spelling b\n"
  expect "spelling '$spelling' is caught" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
done

# 4. Not a word of its own: embedded in a longer word, or inside a long run (a hash).
change new.txt 'a zzyzxquuxes b\n'
expect "a longer word that only contains it passes" "0|" "$(run "$TMP/hashes")"
change new.txt "sha512-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa${WORD}bbbbbbbbbbbbbbbbbbbb==\n"
expect "a long run (a hash) containing it passes" "0|" "$(run "$TMP/hashes")"

# 4b. The sha512- skip is only for an `integrity` value in a lockfile, with a valid digest
# length (MUST E). A 512-bit digest is 86 base64 characters then "==".
B55="$(printf 'B%.0s' {1..55})"
A20="$(printf 'A%.0s' {1..20})"
SRI512="sha512-${A20}/${WORD}/${B55}=="
change package-lock.json "      \"integrity\": \"${SRI512}\",\n"
expect "a lockfile integrity hash whose slashes cut out the word passes" "0|" "$(run "$TMP/hashes")"
change sub/dir/package-lock.json "      \"integrity\": \"${SRI512}\"\n"
expect "the same in a nested lockfile passes" "0|" "$(run "$TMP/hashes")"
change yarn.lock "  integrity ${SRI512}\n"
expect "the yarn.lock integrity form passes" "0|" "$(run "$TMP/hashes")"
change pnpm-lock.yaml "    resolution: {integrity: ${SRI512}}\n"
expect "the pnpm-lock integrity form passes" "0|" "$(run "$TMP/hashes")"
change new.txt "      \"integrity\": \"${SRI512}\",\n"
expect "the same line in a file that is not a lockfile fails (MUST E)" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change package-lock.json "      \"resolved\": \"${SRI512}\",\n"
expect "a lockfile line that is not an integrity field fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change package-lock.json "      \"integrity\": \"sha512-${A20}/${WORD}/${B55}\",\n"
expect "a lockfile integrity value of the wrong length fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change package-lock.json "      \"integrity\": \"${SRI512}\", \"note\": \"${WORD}\"\n"
expect "a name beside the integrity value in a lockfile still fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change package-lock.json "      \"integrity\": \"${SRI512}${WORD}\",\n"
expect "text glued to the integrity value fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change "sha512-${A20}/${WORD}.txt" 'clean\n'
expect "a filename starting with sha512- is checked" "1|a private name was found at file #1:0" "$(run "$TMP/hashes")"
change new.txt 'clean\n'
expect "a title starting with sha256- is checked" "1|a private name was found at pr-title:1" "$(run "$TMP/hashes" "--title=sha256-AAAA/${WORD}/BBBBBBBBBBBBBBBBBBBBBBBBBB")"
expect "a branch starting with sha1- is checked" "1|a private name was found at branch-name:1" "$(run "$TMP/hashes" "--branch=sha1-AAAA/${WORD}/BBBBBBBBBBBBBBBBBBBBBBBBBB")"
change new.txt "see sha512 and ${WORD} here\n"
expect "the word next to the text 'sha512' still fails (negative control)" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"

# 4c. The integrity form must be exact at field position (hold 3, MUST 1); anything else is scanned in full.
change package-lock.json "      \"description\": \"see \\\\\"integrity\\\\\": \\\\\"${SRI512}\\\\\"\"\n"
expect "integrity text inside another string value is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change package-lock.json "      \"integrity2\": \"${SRI512}\",\n"
expect "a key named integrity2 is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change package-lock.json "      \"integrity\": \"${SRI512},\n"
expect "a malformed lockfile line (no closing quote) is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change yarn.lock "# integrity ${SRI512}\n"
expect "a yarn.lock comment is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change yarn.lock "  resolved \"x\" integrity ${SRI512}\n"
expect "a yarn.lock line with the field not at its start is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change pnpm-lock.yaml "    resolution: {integrity: ${SRI512}, tarball: ${WORD}}\n"
expect "text after the digest in a pnpm-lock line is still scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change pnpm-lock.yaml "    resolution: {integrity: ${SRI512}}\n"
expect "the exact pnpm-lock form still passes (positive control)" "0|" "$(run "$TMP/hashes")"

# 4d. bun.lock keeps the digest as the last item of a package's array, on one line.
BUNHEAD="    \"pkg\": [\"pkg@1.0.0\", \"\", { \"dependencies\": { \"a\": \"^1\" } }, "
change bun.lock "${BUNHEAD}\"${SRI512}\"],\n"
expect "a bun.lock integrity hash whose slashes cut out the word passes" "0|" "$(run "$TMP/hashes")"
change sub/dir/bun.lock "${BUNHEAD}\"${SRI512}\"]\n"
expect "the same in a nested bun.lock, last entry, passes" "0|" "$(run "$TMP/hashes")"
change new.txt "${BUNHEAD}\"${SRI512}\"],\n"
expect "a bun.lock line in a file that is not bun.lock is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change bun.lock "    \"${WORD}\": [\"pkg@1.0.0\", \"\", {}, \"${SRI512}\"],\n"
expect "a name beside the digest on a bun.lock line still fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change bun.lock "${BUNHEAD}\"${SRI512}\", \"${WORD}\"],\n"
expect "a bun.lock line whose digest is not the last item is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change bun.lock "${BUNHEAD}\"${SRI512}${WORD}\"],\n"
expect "text glued to a bun.lock digest fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change bun.lock "// ${SRI512}\n"
expect "a bare digest line in bun.lock is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"

# 5. Only what a PR adds counts: a removed line does not.
change old.txt 'rewritten\n'
expect "a removed line with the word passes" "0|" "$(run "$TMP/hashes")"

# 6. An added path with the name: reported as "file #N", never printed (MUST 2).
change "dir/${WORD}-notes.md" 'clean text\n'
got="$(run "$TMP/hashes")"
expect "an added path with the word fails as file #1" "1|a private name was found at file #1:0" "$got"
expect_no_word "added path" "$got"
change "dir/${WORD}-notes.md" "clean\n${WORD}\n"
got="$(run "$TMP/hashes")"
expect "a line hit inside such a file is masked too" "1|a private name was found at file #1:0
a private name was found at file #1:2" "$got"
expect_no_word "line in a named path" "$got"

# 7. A content line that reads like a diff file header cannot blind the parser (MUST 3).
change new.txt "++ decoy\n${WORD}\n"
expect "a '++ ' content line does not hide the next line" "1|a private name was found at file #1:2" "$(run "$TMP/hashes")"
change new.txt "++ b/other.txt\n${WORD}\n"
expect "a fake header line does not move the report" "1|a private name was found at file #1:2" "$(run "$TMP/hashes")"

# 8. Quoted and non-ASCII paths are scanned (MUST 3).
change "café.txt" "${WORD}\n"
expect "a non-ASCII path is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
change 'q"uote.txt' "${WORD}\n"
expect "a path with a quote is scanned" '1|a private name was found at file #1:1' "$(run "$TMP/hashes")"

# 9. Added paths that carry no content lines: binary, empty, pure rename (MUST 4).
fresh
printf 'a\0b\0c' > "$REPO/${WORD}.bin"
commit binary
expect "a binary file with the word in its path fails" "1|a private name was found at file #1:0" "$(run "$TMP/hashes")"
fresh
: > "$REPO/${WORD}-empty.md"
commit empty
expect "an empty file with the word in its path fails" "1|a private name was found at file #1:0" "$(run "$TMP/hashes")"
fresh
"${G[@]}" -C "$REPO" mv mv.txt "${WORD}-notes.txt"
commit rename
expect "a pure rename to a path with the word fails" "1|a private name was found at file #1:0" "$(run "$TMP/hashes")"

# 10. Title, body, branch (the title may start with a dash).
change new.txt 'clean\n'
expect "the PR title is checked" "1|a private name was found at pr-title:1" "$(run "$TMP/hashes" "--title=rename ${WORD} jobs")"
expect "a title starting with a dash is checked" "1|a private name was found at pr-title:1" "$(run "$TMP/hashes" "--title=-${WORD}")"
expect "a clean title starting with a dash passes" "0|" "$(run "$TMP/hashes" "--title=--help")"
expect "the branch name is checked" "1|a private name was found at branch-name:1" "$(run "$TMP/hashes" "--branch=ci/${WORD}-lite")"
expect "the PR body is checked" "1|a private name was found at pr-body:2" "$(run "$TMP/hashes" --body-file "$TMP/body-hit")"

# 11. Commit messages (they land on main through a squash).
change new.txt 'clean\n' "tidy up ${WORD} things"
expect "a commit message is checked" "1|a private name was found at commit #1:1" "$(run "$TMP/hashes")"

# 12. Non-UTF-8 text is scanned, not a failure.
fresh
printf 'caf\xe9 clean\n' > "$REPO/latin.txt"
commit latin
expect "a latin-1 file without the word passes" "0|" "$(run "$TMP/hashes")"
fresh
printf 'caf\xe9 %s\n' "$WORD" > "$REPO/latin.txt"
commit latin
expect "a latin-1 file with the word fails" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"

# 13. A PR cannot swap the list it is judged by: the list comes from outside the head.
fresh
mkdir -p "$REPO/scripts/ci"
printf '%s\n' "$OTHER" > "$REPO/scripts/ci/private-names.sha256"
printf 'uses %s\n' "$WORD" > "$REPO/new.txt"
commit swap
expect "a head that swaps its own digest list still fails against the base list" \
  "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
expect "the same head passes against the swapped list (negative control)" "0|" "$(run "$REPO/scripts/ci/private-names.sha256")"

# 14. Negative control: the same hit with a list that does not hold the word.
change new.txt "uses $WORD here\n"
expect "a list without the word passes the same change" "0|" "$(run "$TMP/other-hashes")"

# 15. Fail closed: no digests, a missing file, an unknown base, no mode.
expect "an empty digest list could not run" "2|" "$(run "$TMP/empty-hashes")"
expect "a missing digest file could not run" "2|" "$(run "$TMP/no-such-file")"
rc=0
python3 "$CHECK" --repo "$REPO" --base no-such-ref --head work --hashes "$TMP/hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
expect "an unknown base could not run (rc, empty stdout)" "2|0" "$rc|$(wc -c < "$TMP/out" | tr -d ' ')"
rc=0
python3 "$CHECK" --repo "$REPO" --hashes "$TMP/hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
expect "no mode could not run" "2" "$rc"

# 16. Whole-tree mode: the same rules over every path and line of one commit.
"${G[@]}" -C "$REPO" checkout -q main
rc=0
python3 "$CHECK" --repo "$REPO" --tree main --hashes "$TMP/hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
expect "a tree with the word in a file fails, place only" "1|a private name was found at file #3:1" "$rc|$(cat "$TMP/out")"
rc=0
python3 "$CHECK" --repo "$REPO" --tree main --hashes "$TMP/other-hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
expect "the same tree passes with a list that lacks the word" "0|" "$rc|$(cat "$TMP/out")"
fresh
mkdir -p "$REPO/d"
printf 'x\n' > "$REPO/d/${WORD}.md"
commit treepath
rc=0
python3 "$CHECK" --repo "$REPO" --tree work --hashes "$TMP/hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
got="$rc|$(cat "$TMP/out")"
expect_no_word "tree path hit" "$got"
expect "a tree path with the word is masked as file #N" "1|a private name was found at file #1:0
a private name was found at file #4:1" "$got"

# 16b. The title, body and branch come from the event payload file (MUST B).
change new.txt 'clean\n'
ev() { printf '%s' "$1" > "$TMP/event.json"; }
evrun() { run "$TMP/hashes" --event "$TMP/event.json"; }
ev '{"pull_request":{"title":"fix a thing","body":"clean\nsecond","head":{"ref":"fix/a-thing"}}}'
expect "a clean event passes" "0|" "$(evrun)"
ev "{\"pull_request\":{\"title\":\"rename ${WORD} jobs\",\"body\":\"x\",\"head\":{\"ref\":\"b\"}}}"
expect "the title is read from the event" "1|a private name was found at pr-title:1" "$(evrun)"
ev "{\"pull_request\":{\"title\":\"t\",\"body\":\"clean\\nsays ${WORD}\",\"head\":{\"ref\":\"b\"}}}"
expect "the body is read from the event" "1|a private name was found at pr-body:2" "$(evrun)"
ev "{\"pull_request\":{\"title\":\"t\",\"body\":null,\"head\":{\"ref\":\"ci/${WORD}-lite\"}}}"
expect "the branch is read from the event, a null body is empty" "1|a private name was found at branch-name:1" "$(evrun)"
ev 'not json'
expect "a malformed event could not run, fixed code only" "2|" "$(evrun)"
expect "the malformed event error is a fixed code" "COULD NOT RUN: bad-input" "$(cat "$TMP/err")"
ev '{"pull_request":{"title":"t"}}'
expect "an event without a branch could not run" "2|" "$(evrun)"
expect "a missing event file could not run" "2|" "$(run "$TMP/hashes" --event "$TMP/no-such-event")"

# 16c. A filename is never printed, and nothing printed is a workflow command (MUST C).
fresh
NLNAME=$'a\n::add-matcher::x\n'"${WORD}.txt"
printf '%s\n' "$WORD" > "$REPO/$NLNAME"
commit newline
got="$(run "$TMP/hashes")"
expect "a filename with a newline and a command is reported as file #1 only" "1|a private name was found at file #1:0
a private name was found at file #1:1" "$got"
if [[ "$got" == *"::add-matcher"* ]]; then bad "a filename reached the output"; else ok "the output never holds the filename"; fi
rc=0
python3 "$CHECK" --repo "$REPO" --base "main
::error::x" --head work --hashes "$TMP/hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
expect "an unknown base with a newline could not run, fixed code only" "2|COULD NOT RUN: git-failed" "$rc|$(cat "$TMP/err")"
rc=0
python3 "$CHECK" --repo "$REPO" --base main --head work --hashes "$TMP/hashes" --stop-commands > "$TMP/out" 2> "$TMP/err" || rc=$?
first="$(sed -n 1p "$TMP/out")"
last="$(tail -n 1 "$TMP/out")"
token="${first#::stop-commands::}"
if [[ "$first" == "::stop-commands::"* && "${#token}" -eq 32 && "$last" == "::${token}::" ]]; then ok "the output opens with stop-commands and ends with its token"; else bad "stop-commands wrapping is wrong"; fi
rc=0
python3 "$CHECK" --repo "$REPO" --base no-such-ref --head work --hashes "$TMP/hashes" --stop-commands > "$TMP/out" 2> "$TMP/err" || rc=$?
if [[ "$rc" == 2 && "$(tail -n 1 "$TMP/out")" == "::"* ]]; then ok "a failed run still resumes commands"; else bad "a failed run does not resume commands"; fi

# 16d. Paths go to git as literal pathspecs (MUST D).
fresh
printf 'clean\n' > "$REPO/*"
printf '%s\n' "$WORD" > "$REPO/a.txt"
commit glob
expect "a file named * does not widen the scan to other files" "1|a private name was found at file #2:1" "$(run "$TMP/hashes")"
fresh
printf '%s\n' "$WORD" > "$REPO/:(exclude)*"
commit exclude
expect "a file named :(exclude)* is still scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
fresh
printf '%s\n' "$WORD" > "$REPO/:colon.txt"
commit colon
expect "a file with a leading colon is still scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"

# 16e. A path with an invalid UTF-8 byte reaches git unchanged, and its lines are scanned (hold 3, MUST 2).
# The index holds raw bytes, so the file is made with plumbing (a filesystem may refuse the name).
fresh
BADBLOB="$(printf '%s\n' "$WORD" | "${G[@]}" -C "$REPO" hash-object -w --stdin)"
"${G[@]}" -C "$REPO" update-index --add --cacheinfo "100644,${BADBLOB},bad"$'\xff'"name.txt"
"${G[@]}" -C "$REPO" commit -q -m badbyte
expect "a file with an invalid UTF-8 byte in its name is scanned" "1|a private name was found at file #1:1" "$(run "$TMP/hashes")"
CLEANBLOB="$(printf 'clean\n' | "${G[@]}" -C "$REPO" hash-object -w --stdin)"
fresh
"${G[@]}" -C "$REPO" update-index --add --cacheinfo "100644,${CLEANBLOB},bad"$'\xff'"name.txt"
"${G[@]}" -C "$REPO" commit -q -m badbyte-clean
expect "the same name with clean text passes (negative control)" "0|" "$(run "$TMP/hashes")"
"${G[@]}" -C "$REPO" reset -q main

# 16f. Any exception ends as one fixed code, printed before commands resume (hold 3, SHOULD).
cat > "$TMP/boom.py" <<'PY'
import importlib.util
import sys

spec = importlib.util.spec_from_file_location("cpn", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def boom(*args, **kwargs):
    raise ZeroDivisionError("secret text from an exception")


mod.scan_pr = boom
sys.argv = [sys.argv[1], "--repo", sys.argv[2], "--base", "main", "--head", "work",
            "--hashes", sys.argv[3], "--stop-commands"]
sys.exit(mod.main())
PY
rc=0
python3 "$TMP/boom.py" "$CHECK" "$REPO" "$TMP/hashes" > "$TMP/out" 2> "$TMP/err" || rc=$?
expect "an injected exception prints only the fixed code" "2|COULD NOT RUN: internal-error" "$rc|$(cat "$TMP/err")"
first="$(sed -n 1p "$TMP/out")"
last="$(tail -n 1 "$TMP/out")"
token="${first#::stop-commands::}"
if [[ "$first" == "::stop-commands::"* && "$last" == "::${token}::" && "$(wc -l < "$TMP/out" | tr -d ' ')" == 2 ]]; then ok "the resume marker still closes the output after an exception"; else bad "no resume marker after an exception"; fi

# 17. Wiring of the job: base-trusted, head as data only (MUST 1).
wf="$(cat "$WORKFLOW")"
has() { [[ "$wf" == *"$1"* ]]; }
lacks() { ! has "$1"; }
if has "pull_request_target:"; then ok "the job runs on pull_request_target"; else bad "the job does not use pull_request_target"; fi
if has "edited"; then ok "a title or body edit re-runs the job"; else bad "no edited type"; fi
if has "ref: \${{ github.sha }}" && has "path: trusted"; then ok "the script comes from the base branch tip"; else bad "no trusted checkout"; fi
if has "trusted/scripts/ci/check-private-names.py" && has "--hashes trusted/scripts/ci/private-names.sha256"; then ok "the script and the list are the trusted copies"; else bad "script or list not from trusted"; fi
if lacks "github.event.pull_request.head.sha }}
          path:" && lacks "ref: \${{ github.event.pull_request.head"; then ok "the PR head is never checked out"; else bad "the PR head is checked out"; fi
if lacks "  pull_request:"; then ok "no pull_request trigger (a PR cannot supply its own workflow)"; else bad "a pull_request trigger exists"; fi
if lacks "continue-on-error"; then ok "the job cannot fail softly"; else bad "continue-on-error present"; fi
if has '--event "${GITHUB_EVENT_PATH}"' && has "--stop-commands"; then ok "title, body and branch come from the event file, output is wrapped"; else bad "no --event or --stop-commands"; fi
if lacks "pull_request.title" && lacks "pull_request.body" && lacks "pull_request.head.ref" && lacks "PR_TITLE" && lacks "PR_BODY" && lacks "PR_BRANCH"; then ok "title, body and branch are never in step env (the runner prints env)"; else bad "a private-text field is in the workflow"; fi
owners="$(cat "$ROOT/.github/CODEOWNERS")"
if [[ "$owners" == *"/scripts/ci/private-names.sha256 "* && "$owners" == *"/scripts/ci/check-private-names.py "* && "$owners" == *"/.github/workflows/private-names.yml "* ]]; then ok "the script, list and workflow have an owner"; else bad "CODEOWNERS lacks an entry"; fi

printf '\nResults: %d passed, %d failed\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
