#!/usr/bin/env bash
# Fixture tests for src/skills/doctor/scripts/check-orphan-processes.sh (#3198)
# The check reads a ps listing (pid ppid etime cputime command) from --ps-file,
# so every case is a fixed fixture, never the live machine.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$ROOT/src/skills/doctor/scripts/check-orphan-processes.sh"
[[ -x "$CHECK" ]] || { echo "FAIL: $CHECK missing or not executable"; exit 1; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-orphans.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { echo "  ✓ $1"; PASS=$((PASS + 1)); }
bad() { echo "  ✗ $1"; FAIL=$((FAIL + 1)); }
has() { case "$OUT" in *"$1"*) return 0 ;; esac; return 1; }

MEM='node /x/node_modules/@modelcontextprotocol/server-memory'
EVR='node /x/node_modules/@modelcontextprotocol/server-everything'
SLACK='/Applications/Slack.app/Contents/MacOS/Slack'

reset() { : > "$TMP/ps.txt"; }
row() { printf ' %s %s %s %s %s\n' "$1" "$2" "$3" "$4" "$5" >> "$TMP/ps.txt"; }

# 2 declared servers
printf '{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}\n' > "$TMP/mcp.json"

run() {
  set +e
  OUT=$("$CHECK" --ps-file "$TMP/ps.txt" --mcp-json "$TMP/mcp.json")
  RC=$?
  set -e
}

# clean: 2 sessions x 2 servers = 4 expected, 4 live
reset
row 100 1 05:00:00 01:00:00 'claude --session-id aaa'
row 101 1 05:00:00 01:00:00 'claude --session-id bbb'
row 200 100 05:00:00 00:00:03 "$EVR"
row 201 100 05:00:00 00:00:03 "$MEM"
row 202 101 05:00:00 00:00:03 "$EVR"
row 203 101 05:00:00 00:00:03 "$MEM"
row 300 1 09:00:00 00:00:01 "$SLACK"
run
if [[ "$RC" -eq 0 ]] && has 'OK orphan-processes' && has 'sessions=2' && has 'mcp=4' && has 'expected=4'; then
  ok "clean: ratio 1.0, idle Slack never listed"; else bad "clean rc=$RC out=$OUT"; fi

# leak: 1 session, 2 declared, 6 live MCP, 3 orphaned (ppid 1), old and idle
reset
row 100 1 05:00:00 01:00:00 'claude --session-id aaa'
row 200 100 05:00:00 00:00:03 "$EVR"
row 201 100 05:00:00 00:00:03 "$MEM"
row 210 1 2-03:00:00 00:00:01 "$MEM"
row 211 1 01:10:00 00:00:02 'uvx --from yg-mcp-thing yg-mcp-thing'
row 212 1 01:10:00 00:00:02 "$EVR"
row 213 1 00:10:00 00:00:02 "$EVR"
row 300 1 09:00:00 00:00:01 "$SLACK"
run
if [[ "$RC" -eq 1 ]] && has 'LEAK ratio' && has 'RECLAIMABLE 210' && has 'RECLAIMABLE 211' && has 'RECLAIMABLE 212' \
   && ! has 'RECLAIMABLE 213' && ! has 'RECLAIMABLE 200' && ! has 'Slack'; then
  ok "leak flagged, orphaned old idle MCP listed, young or parented or non-MCP never listed"
else bad "leak rc=$RC out=$OUT"; fi

# report only: the output names no kill command
if ! has 'kill '; then ok "report only, no kill command printed"; else bad "kill printed: $OUT"; fi

# safety: a claude session is never reclaimable even when it looks idle and orphaned
reset
row 100 1 3-00:00:00 00:00:01 'claude --session-id idle-but-live'
row 200 100 05:00:00 00:00:03 "$EVR"
run
if ! has 'RECLAIMABLE 100'; then ok "live claude session never reclaimable"; else bad "session listed: $OUT"; fi

# real sessions on this machine use --session-id=UUID and --resume (VERIFIED with ps, 2026-12-09)
reset
row 100 1 05:00:00 01:00:00 'claude --output-format stream-json --session-id=5297c1e2-3644'
row 101 1 05:00:00 01:00:00 'claude --output-format stream-json --resume=71e93394-963f'
row 102 1 05:00:00 01:00:00 'claude --output-format stream-json --resume f6317fab-cd11'
row 200 100 05:00:00 00:00:03 "$EVR"
row 201 100 05:00:00 00:00:03 "$MEM"
run
if has 'sessions=3' && has 'mcp=2'; then ok "session-id=UUID and resume forms both count as sessions"; else bad "forms rc=$RC out=$OUT"; fi

# no declared servers (missing .mcp.json): the ratio is NOT checked and the output says so
reset
row 100 1 05:00:00 01:00:00 'claude --session-id=aaa'
row 200 100 05:00:00 00:00:03 "$EVR"
set +e
OUT=$("$CHECK" --ps-file "$TMP/ps.txt" --mcp-json "$TMP/does-not-exist.json")
set -e
if has 'ratio not checked'; then ok "missing mcp json says the ratio was not checked"; else bad "silent skip: $OUT"; fi

# empty listing: could not observe, never clean
reset
run
if [[ "$RC" -eq 2 ]] && has 'UNOBSERVABLE'; then ok "empty listing is UNOBSERVABLE"; else bad "empty rc=$RC out=$OUT"; fi

echo "passed=$PASS failed=$FAIL"
[[ "$FAIL" -eq 0 ]]
