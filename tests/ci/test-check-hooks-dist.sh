#!/usr/bin/env bash
# Test: scripts/ci/check-hooks-dist.sh, the gate build-plugins.sh runs before it packages an
# existing src/hooks/dist it cannot rebuild (no node_modules). Checking two file names let a
# dist without skill.mjs through while the build printed BUILD COMPLETE.
#
# Arms (fixture repo root: src/hooks/{bundles.json,hooks.json,dist}, src/skills/x/SKILL.md):
#   A. current layout, three bundles, one build id                  -> pass
#   B. old layout, gate inside pretool.mjs, no skill.mjs            -> pass (notes skill)
#   C. new pretool.mjs without the gate, no skill.mjs               -> fail
#   D. empty dist                                                   -> fail
#   E. skill.mjs from another build than pretool.mjs                -> fail
#   F. three bundles, no build id on any (built before stamping)    -> pass
#   G. posttool.mjs missing                                         -> fail
#   H. build-plugins.sh calls the gate on the no-node_modules path  -> wired
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
GATE="$REPO_ROOT/scripts/ci/check-hooks-dist.sh"

echo "=== hooks dist gate (check-hooks-dist.sh) ==="
echo ""

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-hooks-dist.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

ID_A="// ork-build-id: aaaaaaaaaaaaaaaa"
ID_B="// ork-build-id: bbbbbbbbbbbbbbbb"
PRETOOL_NEW='export const hooks = { "pretool/guards": () => ({}), "elicitation/elicitation-guard": () => ({}) };'
PRETOOL_OLD='export const hooks = { "pretool/guards": () => ({}), "elicitation/elicitation-guard": () => ({}), "skill/review-post-gate": () => ({}) };'
POSTTOOL='export const hooks = { "posttool/redact": () => ({}) };'
SKILL='export const hooks = { "skill/review-post-gate": () => ({}) };'

# fixture <name> -> prints a fresh repo root with an empty dist
fixture() {
    local root="$WORK/$1"
    mkdir -p "$root/src/hooks/dist" "$root/src/skills/x"
    printf '%s\n' '{ "pretool": "./a.ts", "posttool": "./b.ts", "skill": "./c.ts" }' > "$root/src/hooks/bundles.json"
    cat > "$root/src/hooks/hooks.json" <<'JSON'
{ "hooks": {
  "PreToolUse": [{ "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs", "pretool/guards"] }] }],
  "PostToolUse": [{ "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs", "posttool/redact"] }] }],
  "Elicitation": [{ "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs", "elicitation/elicitation-guard"] }] }]
} }
JSON
    printf '%s\n' '---' 'name: x' 'hooks:' '  PreToolUse:' '    - hooks:' '        - type: command' \
        '          command: "${CLAUDE_PLUGIN_ROOT}/hooks/bin/run-hook.mjs skill/review-post-gate"' '---' 'body' \
        > "$root/src/skills/x/SKILL.md"
    printf '%s\n' "$root"
}
# bundle <root> <name> <id line or ""> <code>
bundle() {
    local f="$1/src/hooks/dist/$2.mjs"
    { echo "// OrchestKit Hooks - $2 bundle"; [[ -n "$3" ]] && echo "$3"; echo "$4"; } > "$f"
}
expect() { # expect <pass|fail> <label> <root>
    local out rc=0
    out="$(bash "$GATE" "$3" 2>&1)" || rc=$?
    if [[ "$1" == pass && "$rc" -eq 0 ]] || [[ "$1" == fail && "$rc" -ne 0 ]]; then
        ok "$2"
    else
        bad "$2 (exit $rc): $out"
    fi
    LAST_OUT="$out"
}

r="$(fixture a)"
bundle "$r" pretool "$ID_A" "$PRETOOL_NEW"; bundle "$r" posttool "$ID_A" "$POSTTOOL"; bundle "$r" skill "$ID_A" "$SKILL"
expect pass "A. current layout, one build id" "$r"

r="$(fixture b)"
bundle "$r" pretool "" "$PRETOOL_OLD"; bundle "$r" posttool "" "$POSTTOOL"
expect pass "B. old layout, gate inside pretool.mjs" "$r"
if [[ "$LAST_OUT" == *"not in"*"skill"* ]]; then ok "B. names the missing skill bundle"; else bad "B. no note for skill: $LAST_OUT"; fi

r="$(fixture c)"
bundle "$r" pretool "$ID_A" "$PRETOOL_NEW"; bundle "$r" posttool "$ID_A" "$POSTTOOL"
expect fail "C. new pretool.mjs without the gate, no skill.mjs" "$r"
if [[ "$LAST_OUT" == *"no handler for skill/review-post-gate"* ]]; then ok "C. names the missing handler"; else bad "C. message: $LAST_OUT"; fi

r="$(fixture d)"
expect fail "D. empty dist" "$r"

r="$(fixture e)"
bundle "$r" pretool "$ID_A" "$PRETOOL_NEW"; bundle "$r" posttool "$ID_A" "$POSTTOOL"; bundle "$r" skill "$ID_B" "$SKILL"
expect fail "E. skill.mjs from another build" "$r"
if [[ "$LAST_OUT" == *"different builds"* ]]; then ok "E. names the build mismatch"; else bad "E. message: $LAST_OUT"; fi

r="$(fixture f)"
bundle "$r" pretool "" "$PRETOOL_NEW"; bundle "$r" posttool "" "$POSTTOOL"; bundle "$r" skill "" "$SKILL"
expect pass "F. no build id on any bundle" "$r"

r="$(fixture g)"
bundle "$r" pretool "$ID_A" "$PRETOOL_NEW"; bundle "$r" skill "$ID_A" "$SKILL"
expect fail "G. posttool.mjs missing" "$r"

if grep -q 'scripts/ci/check-hooks-dist.sh' "$REPO_ROOT/scripts/build-plugins.sh"; then
    ok "H. build-plugins.sh runs the gate"
else
    bad "H. build-plugins.sh does not run scripts/ci/check-hooks-dist.sh"
fi

echo ""
echo "  $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
