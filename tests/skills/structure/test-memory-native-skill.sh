#!/usr/bin/env bash
# The memory skill (the remember verb and search, load, history, status) runs on native
# memory files and does not need an MCP server. Positive checks first, then the guards
# that keep the graph out of the required path and the skill loadable.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
SKILL="$ROOT/src/skills/memory/SKILL.md"
SCRIPT="$ROOT/src/skills/memory/scripts/native-memory.mjs"
CASES="$ROOT/src/skills/memory/test-cases.json"
fail=0
check() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; fail=$((fail+1)); fi; }

sections=$(mktemp -d "${TMPDIR:-/tmp}/ork-sections.XXXXXX")
trap 'rm -rf "$sections"' EXIT
fm="$sections/frontmatter"
awk '/^---$/{n++; next} n==1{print} n>=2{exit}' "$SKILL" > "$fm"
awk '/^compatibility:/' "$fm" > "$sections/compatibility"
awk '/^## Verb: remember/,/^## References/ {
  if (!/^[[:space:]]*>/ && !/legacy/) print
}' "$SKILL" > "$sections/remember"

check "script exists" '[ -f "$SCRIPT" ]'
check "remember and search have no required memory server metadata" '! grep -Eq "^[[:space:]]*mcp-server:[[:space:]]*memory" "$fm"'
check "remember workflow and confirmations need no graph tools" '! { sed -n "/^## Verb: remember/,/^## The retired graph/p" "$SKILL"; cat "$ROOT"/src/skills/memory/references/{examples,confirmation-templates}.md; } | grep -Ei "mcp__memory__|stored in knowledge graph|created entity"'
check "search runs without graph tools" '! sed -n "/^## .*search.*Search Memory Files/,/^## .*load/p" "$ROOT/src/skills/memory/references/memory-commands.md" | grep -E "mcp__memory__"'
check "remember step calls the script" 'grep -q "native-memory.mjs remember" "$SKILL"'
check "search, load, history and status call the script" 'for v in search load history status; do grep -q "native-memory.mjs $v" "$ROOT/src/skills/memory/references/memory-commands.md" || exit 1; done'
check "compatibility line says no MCP server is needed" 'grep -q "needs no MCP server" "$sections/compatibility"'
check "compatibility line is 1 to 500 characters" 'n=$(grep -E "^compatibility:" "$fm" | sed -E "s/^compatibility: *\"?//; s/\"$//" | tr -d "\n" | wc -c); [ "$n" -ge 1 ] && [ "$n" -le 500 ]'
check "the old 'need a memory MCP server' claim is gone from the frontmatter" '! grep -qiE "(remember|search) need a memory MCP" "$sections/compatibility"'
check "the remember verb no longer calls a graph write tool" '! grep -qE "mcp__memory__(create_entities|create_relations)" "$sections/remember"'
check "the skill says the server is not bundled" 'grep -q "does not bundle" "$SKILL"'
check "allowed-tools lists no graph tools (step 2 of #4537)" '! grep -q "^allowed-tools:.*mcp__memory__" "$fm"'
check "no data decision: nothing in the skill deletes or migrates graph entities" '! grep -rEq "delete_entities|delete_observations|delete_relations" "$ROOT/src/skills/memory/SKILL.md" "$ROOT/src/skills/memory/references/memory-commands.md" "$SCRIPT"'
check "the script never reaches for a network or an MCP client" '! grep -Eq "fetch\(|https?\.request|net\.connect|@modelcontextprotocol" "$SCRIPT"'
check "test-cases.json is valid and names the script for remember" 'python3 -I -c "import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if any(\"native-memory.mjs remember\" in b for c in d[\"testCases\"] for b in c[\"expectedBehavior\"]) else 1)" "$CASES"'
check "no test case still expects a graph write for remember" '! python3 -I -c "import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if any(\"create_entities\" in b and \"not\" not in b.lower() for c in d[\"testCases\"] for b in c[\"expectedBehavior\"]) else 1)" "$CASES"'
check "frontmatter keeps the required keys and SKILL.md name" '[ "$(basename "$SKILL")" = "SKILL.md" ] && grep -q "^name: memory$" "$fm" && grep -q "^description:" "$fm"'
check "SKILL.md stays under 500 lines" '[ "$(wc -l < "$SKILL")" -lt 500 ]'
check "functional test passes" 'node "$ROOT/tests/skills/functional/test-memory-native.mjs" >/dev/null'

if [ "$fail" -gt 0 ]; then echo "$fail check(s) failed"; exit 1; fi
echo "PASS: memory native skill checks"
