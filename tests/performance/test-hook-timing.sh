#!/usr/bin/env bash
# ============================================================================
# Hook Timing Performance Test
# ============================================================================
# Verifies that the three shipped hooks answer within acceptable time limits,
# executed via run-hook.mjs the way Claude Code spawns them.
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
HOOKS_BIN="$PROJECT_ROOT/src/hooks/bin/run-hook.mjs"

PASS_COUNT=0
FAIL_COUNT=0
WARN_COUNT=0

pass() { echo "  ✓ $1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { echo "  ✗ $1"; FAIL_COUNT=$((FAIL_COUNT + 1)); }
warn() { echo "  ⚠ $1"; WARN_COUNT=$((WARN_COUNT + 1)); }

# Timing thresholds (milliseconds, Node startup included)
HOOK_LATENCY_TARGET=300
HOOK_LATENCY_LIMIT=500

get_time_ms() { node -e 'process.stdout.write(String(Date.now()))'; }

[[ -f "$HOOKS_BIN" ]] || { echo "  ✗ run-hook.mjs not found at $HOOKS_BIN"; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
export CLAUDE_PROJECT_DIR="$WORK"

# time_hook <label> <hook-key> <json>
time_hook() {
    local start duration rc=0
    printf '%s' "$3" >"$WORK/input.json"
    start=$(get_time_ms)
    node "$HOOKS_BIN" "$2" <"$WORK/input.json" >"$WORK/out" || rc=$?
    duration=$(($(get_time_ms) - start))
    if [[ $rc -ne 0 || ! -s "$WORK/out" ]]; then
        fail "$1: hook did not answer (exit $rc)"
    elif [[ "$duration" -lt "$HOOK_LATENCY_TARGET" ]]; then
        pass "$1: ${duration}ms (<${HOOK_LATENCY_TARGET}ms)"
    elif [[ "$duration" -lt "$HOOK_LATENCY_LIMIT" ]]; then
        warn "$1: ${duration}ms (acceptable but >target)"
    else
        fail "$1: ${duration}ms (exceeds ${HOOK_LATENCY_LIMIT}ms)"
    fi
}

echo "Hook Timing Performance Tests"
time_hook "guards (Bash)" pretool/guards '{"tool_name":"Bash","tool_input":{"command":"echo test"}}'
time_hook "guards (Write)" pretool/guards '{"tool_name":"Write","tool_input":{"file_path":"/tmp/test.txt","content":"test"}}'
time_hook "secret-handler" posttool/secret-handler '{"tool_name":"Bash","tool_input":{"command":"echo test"},"tool_response":"test"}'
time_hook "mcp-output-transform" posttool/mcp-output-transform '{"tool_name":"mcp__probe__x","tool_response":"test"}'

echo ""
echo "  Results: $PASS_COUNT passed, $FAIL_COUNT failed, $WARN_COUNT warnings"
[[ $FAIL_COUNT -eq 0 ]]
