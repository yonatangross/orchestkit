#!/usr/bin/env bash
# Orphaned Claude Code child processes, for /ork:doctor (#3198). REPORT ONLY:
# it prints findings and never kills anything.
#
# Targets a process FAMILY, never "old and idle" alone (that describes every
# well-behaved background app). One pattern, MCP_RE, is used both to count and
# to list, so the two can never disagree.
#
#   sessions=N mcp=M expected=E   live claude sessions (--session-id or --resume), live MCP
#                                 server processes, declared servers x sessions
#   LEAK ratio R                  mcp / expected is above --threshold (default 1.5)
#   RECLAIMABLE PID ...           an MCP-family process whose parent is init
#                                 (ppid 1), older than --min-age-min (default 30),
#                                 with under --max-cpu-sec (default 5) of CPU
#
# A claude session itself is never listed: the family test excludes it first.
#
# Usage: check-orphan-processes.sh [--ps-file F] [--mcp-json F]
#          [--threshold R] [--min-age-min N] [--max-cpu-sec N]
# --ps-file holds `ps -axo pid=,ppid=,etime=,time=,command=` output; without it
# the live listing is read.
#
# Exit 0 clean. Exit 1 leak or reclaimable processes found. Exit 2 could not
# observe (empty listing).

set -euo pipefail

PS_FILE=""
MCP_JSON=".mcp.json"
THRESHOLD="1.5"
MIN_AGE_MIN=30
MAX_CPU_SEC=5

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ps-file) PS_FILE="$2"; shift 2 ;;
    --mcp-json) MCP_JSON="$2"; shift 2 ;;
    --threshold) THRESHOLD="$2"; shift 2 ;;
    --min-age-min) MIN_AGE_MIN="$2"; shift 2 ;;
    --max-cpu-sec) MAX_CPU_SEC="$2"; shift 2 ;;
    *) echo "usage: check-orphan-processes.sh [--ps-file F] [--mcp-json F] [--threshold R] [--min-age-min N] [--max-cpu-sec N]" >&2; exit 2 ;;
  esac
done

if [[ -z "$PS_FILE" ]]; then
  PS_FILE="$(mktemp "${TMPDIR:-/tmp}/ork-orphans-ps.XXXXXX")"
  trap 'rm -f "$PS_FILE"' EXIT
  ps -axo pid=,ppid=,etime=,time=,command= > "$PS_FILE"
fi

if [[ ! -s "$PS_FILE" ]]; then
  echo "UNOBSERVABLE empty process listing"
  exit 2
fi

DECLARED=0
if [[ -f "$MCP_JSON" ]]; then
  DECLARED="$(node -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Object.keys(s.mcpServers||{}).length)}catch(e){process.exit(3)}' "$MCP_JSON")" || {
    echo "UNOBSERVABLE $MCP_JSON is not valid JSON"
    exit 2
  }
fi

# One pattern for count and list. Paths are anchored to path separators or word
# starts so ~/Library/pnpm/... node binaries never match as GUI apps.
MCP_RE='(@modelcontextprotocol/|mcp-server-|/server-memory|yg-mcp-|context7-mcp|@upstash/context7)'
SESSION_RE='(^|/)claude( .*)? --(session-id|resume)[= ]'

awk -v mcp_re="$MCP_RE" -v sess_re="$SESSION_RE" -v declared="$DECLARED" \
    -v thr="$THRESHOLD" -v min_age="$((MIN_AGE_MIN * 60))" -v max_cpu="$MAX_CPU_SEC" '
function secs(t,   d, parts, n, s, i) {
  d = 0
  if (index(t, "-") > 0) { split(t, a, "-"); d = a[1]; t = a[2] }
  n = split(t, parts, ":")
  s = 0
  for (i = 1; i <= n; i++) s = s * 60 + parts[i]
  return s + d * 86400
}
{
  pid = $1; ppid = $2; et = $3; cpu = $4
  cmd = $0
  sub(/^[ ]*[0-9]+[ ]+[0-9]+[ ]+[^ ]+[ ]+[^ ]+[ ]+/, "", cmd)
  if (cmd ~ sess_re) { sessions++; next }
  if (cmd ~ mcp_re) {
    mcp++
    if (ppid == 1 && secs(et) >= min_age && secs(cpu) < max_cpu) {
      recl[++nr] = "RECLAIMABLE " pid " age=" et " cpu=" cpu " " substr(cmd, 1, 90)
    }
  }
}
END {
  expected = declared * sessions
  printf "sessions=%d mcp=%d expected=%d\n", sessions, mcp, expected
  found = 0
  if (declared == 0) print "NOTE: ratio not checked, no declared MCP servers found (pass --mcp-json with the project .mcp.json)"
  if (expected > 0 && mcp / expected > thr) {
    printf "LEAK ratio %.1f (mcp %d against expected %d, threshold %s)\n", mcp / expected, mcp, expected, thr
    found = 1
  }
  for (i = 1; i <= nr; i++) { print recl[i]; found = 1 }
  if (found) {
    print "NOTE: report only. Nothing was stopped. Review each RECLAIMABLE line, then end it yourself."
    exit 1
  }
  print "OK orphan-processes: no leak, nothing reclaimable"
}' "$PS_FILE"
