#!/usr/bin/env bash
# Row counts from the historical coordination database (sessions.db).
#
# Nothing has written sessions.db since 11.0 (#5665), so the counts are what
# was there at the upgrade. The original is never opened: the script copies
# sessions.db and its -wal file into a private temporary directory, opens the
# copy normally (so SQLite folds in rows still held in the WAL), queries it
# and deletes the directory. Opening the original read-only would either
# create -wal and -shm files next to it or skip committed rows in the WAL,
# depending on the SQLite build and the URI. The -shm file is not copied:
# SQLite rebuilds it from the WAL, and a copy could be out of step.
#
# It never fails: a missing or empty file, a missing sqlite3, a failed copy,
# a missing table or a failed query each print one plain line, and the exit
# code is 0. tests/unit/test-analytics-coordination-history.sh pins this.
#
# Usage: coordination-history.sh [path to sessions.db]

set -uo pipefail

DB="${1:-$HOME/.local/state/orchestkit/sessions.db}"

if [[ ! -f "$DB" ]]; then
  echo "no coordination history: $DB does not exist"
  exit 0
fi
if [[ ! -s "$DB" ]]; then
  echo "no coordination history: $DB is empty"
  exit 0
fi
if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "sqlite3 is not installed, so $DB cannot be read"
  exit 0
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-coordination-history.XXXXXX" 2>/dev/null)" || {
  echo "could not make a temporary directory, so $DB was not read"
  exit 0
}
trap 'rm -rf "$WORK"' EXIT
COPY="$WORK/sessions.db"
if ! cp "$DB" "$COPY" 2>/dev/null || { [[ -f "$DB-wal" ]] && ! cp "$DB-wal" "$COPY-wal" 2>/dev/null; }; then
  echo "could not copy $DB, so it was not read"
  exit 0
fi

count() { # count <label> <sql>
  local out
  if out="$(sqlite3 "$COPY" "$2" 2>/dev/null)" && [[ -n "$out" ]]; then
    echo "$1: $out"
  else
    echo "$1: not recorded (no such table, or the query failed)"
  fi
}

count "sessions marked running when the writers stopped" "SELECT COUNT(*) FROM sessions WHERE status='running'"
count "skill invocations before 11.0" "SELECT COUNT(*) FROM skill_invocation"
exit 0
