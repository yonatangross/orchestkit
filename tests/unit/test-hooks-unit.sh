#!/bin/bash
# Hook Unit Tests
# Tests individual hooks with mocked inputs via run-hook.mjs
#
# Usage: ./test-hooks-unit.sh [--verbose]
# Exit codes: 0 = all pass, 1 = failures found
#
# IMPORTANT: Every test entry here MUST correspond to an existing hook.
# If a hook is removed, its test MUST be removed too.
# An unknown key answers silent success, so each hook is checked against the
# entries map and asserted on a verdict only that hook can produce.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
HOOKS_DIR="$PROJECT_ROOT/src/hooks"
FIXTURES_DIR="$PROJECT_ROOT/tests/fixtures"
RUN_HOOK="$HOOKS_DIR/bin/run-hook.mjs"

VERBOSE="${1:-}"
FAILED=0
PASSED=0

TEST_TMP=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")
trap 'rm -rf "$TEST_TMP"' EXIT
export CLAUDE_PROJECT_DIR="$TEST_TMP"
export CLAUDE_PLUGIN_ROOT="$PROJECT_ROOT/plugins/ork"

ok() { echo "  PASS $1"; PASSED=$((PASSED + 1)); }
bad() { echo "  FAIL $1"; FAILED=$((FAILED + 1)); }

echo "=========================================="
echo "  Hook Unit Tests"
echo "=========================================="

echo "Hook bundles"
for bundle in dist/pretool.mjs dist/posttool.mjs; do
    if [[ -s "$HOOKS_DIR/$bundle" ]]; then ok "$bundle"; else bad "$bundle (not found or empty)"; fi
done

echo "hooks.json"
HOOKS_JSON="$HOOKS_DIR/hooks.json"
if jq empty "$HOOKS_JSON"; then ok "valid JSON"; else bad "invalid JSON"; fi
REGISTERED="$(jq -r '[.hooks[][] | .hooks[] | .args[-1]] | sort | join(" ")' "$HOOKS_JSON")"
WANT="elicitation/elicitation-guard inject posttool/mcp-output-transform posttool/secret-handler pretool/guards write write write"
if [[ "$REGISTERED" == "$WANT" ]]; then ok "registers exactly: $WANT"; else bad "registers '$REGISTERED', want '$WANT'"; fi

# run_ts_hook <hook> <json>: stdout of a run that exited 0, else the token ERROR.
run_ts_hook() {
    local rc=0 out
    printf '%s' "$2" >"$TEST_TMP/input.json"
    out=$(node "$RUN_HOOK" "$1" <"$TEST_TMP/input.json" 2>"$TEST_TMP/error.txt") || rc=$?
    if [[ $rc -ne 0 ]]; then
        [[ "$VERBOSE" == "--verbose" ]] && cat "$TEST_TMP/error.txt" >&2
        echo "ERROR"
        return 0
    fi
    printf '%s' "$out"
}

# expect <label> <hook output> <wanted>: reads the one fact each hook answers
# with. The jq program is a literal; nothing is interpolated into it.
expect() {
    local got
    printf '%s' "$2" >"$TEST_TMP/out.json"
    got=$(jq -r '
        .hookSpecificOutput as $h
        | if $h.permissionDecision then $h.permissionDecision
          elif $h.updatedToolOutput then ($h.updatedToolOutput | tojson)
          elif .continue then "no-decision"
          else "unknown" end' "$TEST_TMP/out.json") || got="ERROR"
    if [[ "$got" == *"$3"* ]]; then ok "$1"; else bad "$1: wanted $3, got $got"; fi
}

SAFE_BASH="$(jq -c '.pretool_bash_safe' "$FIXTURES_DIR/hook-inputs.json")"
FAKE_KEY="AKIA$(printf 'BBBBBBBBBBBBBBBB')"

echo "pretool/guards"
expect "safe command: no decision" "$(run_ts_hook pretool/guards "$SAFE_BASH")" \
    'no-decision'
expect "terraform destroy: deny" \
    "$(run_ts_hook pretool/guards '{"tool_name":"Bash","tool_input":{"command":"terraform destroy"}}')" \
    'deny'

echo "posttool/secret-handler"
expect "masks a key and keeps the output shape" \
    "$(run_ts_hook posttool/secret-handler "{\"tool_name\":\"Bash\",\"tool_response\":{\"stdout\":\"$FAKE_KEY\",\"stderr\":\"\"}}")" \
    '{"stdout":"[REDACTED:aws-access-key-id]","stderr":""}'

echo "posttool/mcp-output-transform"
expect "redacts an email from an MCP result" \
    "$(CLAUDE_PLUGIN_OPTION_MCP_OUTPUT_REDACTION=true run_ts_hook posttool/mcp-output-transform '{"tool_name":"mcp__probe__x","tool_response":"mail someone@example.com"}')" \
    '[REDACTED_EMAIL]'

echo ""
echo "=========================================="
echo "  Results: $PASSED passed, $FAILED failed"
echo "=========================================="
[[ $FAILED -eq 0 ]]
