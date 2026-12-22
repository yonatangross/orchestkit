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
# Starts src/hooks/bin/run-hook.mjs with a private bundle dir (ORK_HOOKS_DIST_DIR).
RUN_HOOK_WITH_DIST="$PROJECT_ROOT/tests/hooks/run-hook-with-dist.mjs"

VERBOSE="${1:-}"
FAILED=0
PASSED=0

TEST_TMP=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")
# Absolute at once: a relative TMPDIR would resolve again from src/hooks for the
# build below, so the bundles would land elsewhere, the runner would fall back to
# the committed ones, and the trap would miss them (#5880 review).
TEST_TMP="$(cd "$TEST_TMP" && pwd -P)"
trap 'rm -rf "$TEST_TMP"' EXIT
export CLAUDE_PROJECT_DIR="$TEST_TMP"
export CLAUDE_PLUGIN_ROOT="$PROJECT_ROOT/plugins/ork-guards"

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
REGISTERED="$(jq -r '[.hooks[][] | .hooks[] | .args[1:] | join(":")] | sort | join(" ")' "$HOOKS_JSON")"
WANT="elicitation/elicitation-guard posttool/mcp-output-transform posttool/secret-handler pretool/guards:PreSkillShellCommand pretool/guards:scoped skill/review-post-gate:scoped skill/review-session skill/review-session"
if [[ "$REGISTERED" == "$WANT" ]]; then ok "registers exactly: $WANT"; else bad "registers '$REGISTERED', want '$WANT'"; fi

# The committed bundles are release-owned (#3578) and lag the source between
# releases, so a run against them tests an old bundle: on 2026-12-19 every push
# without src/ changes failed here, because the committed posttool bundle
# predated the runner's supportsMcpKeepSecretResults check (#5788). CI builds
# before this test (plugin-validation.yml); the local pre-push skips the build
# when src/ is unchanged. So build from source into this run's temp dir and run
# the hooks from there through the test entry that reads it. No tracked file
# is written.
echo "Bundles built from source"
BUILT_DIST="$TEST_TMP/dist"
if (cd "$HOOKS_DIR" && ORK_HOOKS_OUT_DIR="$BUILT_DIST" node esbuild.config.mjs) >"$TEST_TMP/build.log" 2>&1; then
    ok "built into a temp dir"
else
    bad "build failed (src/hooks needs its dependencies: cd src/hooks && bun install --frozen-lockfile)"
    tail -20 "$TEST_TMP/build.log"
    exit 1
fi

# run_ts_hook <hook> <json>: stdout of a run that exited 0, else the token ERROR.
run_ts_hook() {
    local rc=0 out
    printf '%s' "$2" >"$TEST_TMP/input.json"
    out=$(ORK_HOOKS_DIST_DIR="$BUILT_DIST" node "$RUN_HOOK_WITH_DIST" "$1" <"$TEST_TMP/input.json" 2>"$TEST_TMP/error.txt") || rc=$?
    # The runner ignores a bundle dir that does not exist and loads the committed
    # bundles without failing. Its override notice names the dir it loaded: a run
    # without this exact dir did not test the source.
    if ! grep -qF "overrides hook bundles to \"$BUILT_DIST\"" "$TEST_TMP/error.txt"; then
        echo "  (the run did not load $BUILT_DIST)" >&2
        rc=1
    fi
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
