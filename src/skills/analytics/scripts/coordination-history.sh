#!/usr/bin/env bash
# Row counts from the historical coordination database (sessions.db).
#
# Nothing has written sessions.db since 11.0 (#5665), so the counts are what
# was there at the upgrade. The file is opened as an immutable SQLite URI:
# SQLite then takes no lock and creates no journal, -wal or -shm file, even
# for a database left in WAL mode (a mode=ro open creates both on SQLite
# 3.54.1 and fails on the macOS 3.54.0 build). The file itself is never
# written.
#
# It never fails: a missing or empty file, a missing sqlite3, a missing table
# or a failed query each print one plain line, and the exit code is 0.
# tests/unit/test-analytics-coordination-history.sh pins this.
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

# A URI filename treats %, ? and # as syntax; encode them (and spaces).
path="${DB//%/%25}"
path="${path//\?/%3F}"
path="${path//#/%23}"
path="${path// /%20}"
URI="file:${path}?immutable=1"

count() { # count <label> <sql>
  local out
  if out="$(sqlite3 -readonly "$URI" "$2" 2>/dev/null)" && [[ -n "$out" ]]; then
    echo "$1: $out"
  else
    echo "$1: not recorded (no such table, or the query failed)"
  fi
}

count "sessions marked running when the writers stopped" "SELECT COUNT(*) FROM sessions WHERE status='running'"
count "skill invocations before 11.0" "SELECT COUNT(*) FROM skill_invocation"
exit 0
