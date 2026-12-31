#!/bin/bash
# src/skills/analytics/scripts/coordination-history.sh reads the historical
# sessions.db without side effects (#5881 review).
#
# For a missing file, a zero-byte file, a WAL-mode file with no tables, a
# WAL-mode file with rows, and one whose committed rows are still only in the
# WAL, it asserts the printed line, exit code 0, that the directory holds
# exactly the same files with the same bytes afterwards, and that the script
# left nothing in its temporary directory. It runs
# with every distinct sqlite3 on PATH, so a machine with both the system and a
# Homebrew build checks both, and once with no sqlite3 at all.
#
# Usage: ./test-analytics-coordination-history.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SUT="$PROJECT_ROOT/src/skills/analytics/scripts/coordination-history.sh"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/ork-coordhist.XXXXXX") || exit 1
WORK=$(cd "${WORK:?}" && pwd -P)
trap 'rm -rf "$WORK"' EXIT

FAILED=0
PASSED=0
ok() { echo "  PASS $1"; PASSED=$((PASSED + 1)); }
bad() { echo "  FAIL $1"; FAILED=$((FAILED + 1)); }

if ! command -v sqlite3 >/dev/null 2>&1; then
    echo "SKIP: sqlite3 is not installed, so no fixture database can be made"
    exit 0
fi
MAKER="$(command -v sqlite3)"

# snapshot <dir>: every file name with its checksum, sorted.
snapshot() {
    (cd "$1" && find . -type f -print0 | sort -z | xargs -0 cksum 2>/dev/null) || true
}

# check <label> <sqlite3 dir or ""> <fixture dir> <db path> <wanted text>...
check() {
    local label="$1" bin_dir="$2" dir="$3" db="$4"
    shift 4
    local before after out rc=0 path_env="$PATH"
    if [[ "$bin_dir" == "none" ]]; then path_env="/nonexistent"; elif [[ -n "$bin_dir" ]]; then path_env="$bin_dir:$PATH"; fi
    before="$(snapshot "$dir")"
    out="$(PATH="$path_env" TMPDIR="$SUT_TMP" /bin/bash "$SUT" "$db" 2>&1)" || rc=$?
    after="$(snapshot "$dir")"
    if [[ $rc -ne 0 ]]; then bad "$label: exit $rc"; return; fi
    if [[ "$before" != "$after" ]]; then bad "$label: files changed: [$before] -> [$after]"; return; fi
    if [[ -n "$(find "$SUT_TMP" -mindepth 1 -print -quit)" ]]; then bad "$label: left files in its temporary directory"; return; fi
    local want
    for want in "$@"; do
        if [[ "$out" != *"$want"* ]]; then bad "$label: wanted '$want', got '$out'"; return; fi
    done
    ok "$label"
}

# Fixtures, made once with whichever sqlite3 comes first.
mkdir -p "$WORK/missing" "$WORK/zero" "$WORK/wal-empty" "$WORK/wal-rows" "$WORK/odd name?#%"
: >"$WORK/zero/sessions.db"
"$MAKER" "$WORK/wal-empty/sessions.db" "PRAGMA journal_mode=WAL;" >/dev/null
"$MAKER" "$WORK/wal-rows/sessions.db" "PRAGMA journal_mode=WAL;
CREATE TABLE sessions (status TEXT);
INSERT INTO sessions VALUES ('running'), ('running'), ('stopped');
CREATE TABLE skill_invocation (skill TEXT);
INSERT INTO skill_invocation VALUES ('a'), ('b'), ('c'), ('d');
PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null
# Some builds keep the -wal and -shm files after close. Copy that state as
# "sidecars present", then remove them from the clean fixtures by exact path.
mkdir -p "$WORK/wal-sidecars"
cp "$WORK/wal-rows/"sessions.db* "$WORK/wal-sidecars/"
rm -f "$WORK/wal-rows/sessions.db-wal" "$WORK/wal-rows/sessions.db-shm" \
    "$WORK/wal-empty/sessions.db-wal" "$WORK/wal-empty/sessions.db-shm"
cp "$WORK/wal-rows/sessions.db" "$WORK/odd name?#%/sessions.db"
# Committed rows that are only in the WAL: the files are copied while the
# writer is still open, before any checkpoint folds the WAL into the database.
mkdir -p "$WORK/maker" "$WORK/wal-uncheckpointed"
"$MAKER" "$WORK/maker/w.db" "PRAGMA journal_mode=WAL;" "PRAGMA wal_autocheckpoint=0;" \
    "CREATE TABLE sessions (status TEXT); INSERT INTO sessions VALUES ('running');" \
    "CREATE TABLE skill_invocation (skill TEXT); INSERT INTO skill_invocation VALUES ('a');" \
    ".shell cp $WORK/maker/w.db $WORK/wal-uncheckpointed/sessions.db" \
    ".shell cp $WORK/maker/w.db-wal $WORK/wal-uncheckpointed/sessions.db-wal" \
    ".shell cp $WORK/maker/w.db-shm $WORK/wal-uncheckpointed/sessions.db-shm" >/dev/null
if [[ ! -s "$WORK/wal-uncheckpointed/sessions.db-wal" ]]; then echo "could not make the WAL fixture"; exit 1; fi
SUT_TMP="$WORK/sut-tmp"
mkdir -p "$SUT_TMP"

# Every distinct sqlite3 on PATH, by resolved path.
BINS=()
while IFS= read -r b; do
    real="$(cd "$(dirname "$b")" && pwd -P)/$(basename "$b")"
    seen=0
    for x in "${BINS[@]+"${BINS[@]}"}"; do [[ "$x" == "$real" ]] && seen=1; done
    [[ $seen -eq 0 ]] && BINS+=("$real")
done < <(type -ap sqlite3)

for bin in "${BINS[@]}"; do
    ver="$("$bin" --version | cut -d' ' -f1)"
    bdir="$WORK/bin-$ver"
    mkdir -p "$bdir"
    ln -sf "$bin" "$bdir/sqlite3"
    echo "sqlite3 $ver ($bin)"
    check "missing file" "$bdir" "$WORK/missing" "$WORK/missing/sessions.db" "does not exist"
    check "zero-byte file" "$bdir" "$WORK/zero" "$WORK/zero/sessions.db" "is empty"
    check "WAL file with no tables" "$bdir" "$WORK/wal-empty" "$WORK/wal-empty/sessions.db" \
        "sessions marked running when the writers stopped: not recorded" "skill invocations before 11.0: not recorded"
    check "WAL file with rows" "$bdir" "$WORK/wal-rows" "$WORK/wal-rows/sessions.db" \
        "sessions marked running when the writers stopped: 2" "skill invocations before 11.0: 4"
    check "WAL file with its -wal and -shm files present" "$bdir" "$WORK/wal-sidecars" "$WORK/wal-sidecars/sessions.db" \
        "skill invocations before 11.0: 4"
    check "rows committed but still only in the WAL" "$bdir" "$WORK/wal-uncheckpointed" "$WORK/wal-uncheckpointed/sessions.db" \
        "sessions marked running when the writers stopped: 1" "skill invocations before 11.0: 1"
    check "path with ? # % and a space" "$bdir" "$WORK/odd name?#%" "$WORK/odd name?#%/sessions.db" \
        "skill invocations before 11.0: 4"
done

echo "no sqlite3 on PATH"
check "no sqlite3" "none" "$WORK/wal-rows" "$WORK/wal-rows/sessions.db" "sqlite3 is not installed"

echo ""
echo "Results: $PASSED passed, $FAILED failed"
[[ $FAILED -eq 0 ]]
