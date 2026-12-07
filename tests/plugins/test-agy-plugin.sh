#!/usr/bin/env bash
# The Antigravity export (plugins/ork-agy) must carry only agent tiers agy
# 1.5.25 loads: inherit, flash_lite, flash, pro (case-insensitive), or no
# model key. Any other value makes agy skip the agent ("Invalid model tier").
#
# Usage: test-agy-plugin.sh [agy-plugin-dir]
# The optional argument points the check at a copy, which is how the planted
# bad-tier proof runs.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PROJECT_ROOT="${CLAUDE_PROJECT_DIR:-$DEFAULT_ROOT}"
AGY_ROOT="${1:-$PROJECT_ROOT/plugins/ork-agy}"
ORK_ROOT="$PROJECT_ROOT/plugins/ork"

fail() { echo "FAIL: $*"; exit 1; }

[[ -f "$AGY_ROOT/plugin.json" ]] || fail "missing $AGY_ROOT/plugin.json"
[[ -d "$AGY_ROOT/agents" ]] || fail "missing $AGY_ROOT/agents"
[[ "$(jq -r '.name' "$AGY_ROOT/plugin.json")" == "ork" ]] || fail "agy plugin.json name is not ork"
ork_version="$(jq -r '.version // empty' "$ORK_ROOT/plugin.json")"
agy_version="$(jq -r '.version // empty' "$AGY_ROOT/plugin.json")"
[[ -n "$ork_version" ]] || fail "$ORK_ROOT/plugin.json has no version to compare against"
[[ "$agy_version" == "$ork_version" ]] \
  || fail "agy plugin.json version '$agy_version' differs from ork '$ork_version'"
[[ -f "$AGY_ROOT/skills/brainstorm/SKILL.md" ]] || fail "skills link does not resolve to the ork skills"

ork_count="$(find "$ORK_ROOT/agents" -maxdepth 1 -name '*.md' | wc -l | tr -d ' ')"
agy_count="$(find "$AGY_ROOT/agents" -maxdepth 1 -name '*.md' | wc -l | tr -d ' ')"
[[ "$agy_count" == "$ork_count" ]] || fail "agy export has $agy_count agents, ork has $ork_count"

bad=0
for agent in "$AGY_ROOT"/agents/*.md; do
  tier="$(awk '/^---$/{n++; if (n==2) exit; next} n==1 && /^model:/{sub(/^model:[ \t]*/, ""); print; exit}' "$agent")"
  [[ -z "$tier" ]] && continue
  case "$(printf '%s' "$tier" | tr '[:upper:]' '[:lower:]')" in
    inherit|flash_lite|flash|pro) ;;
    *) echo "FAIL: $(basename "$agent") has model '$tier', agy accepts inherit|flash_lite|flash|pro"; bad=$((bad + 1)) ;;
  esac
done
[[ "$bad" -eq 0 ]] || exit 1

# The build must refuse a Claude Code tier it has no mapping for, rather than
# export an agent agy would skip.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
if build_out="$(AGY_SOURCE_PLUGIN="$SCRIPT_DIR/fixtures/agy-unmapped-tier" AGY_OUTPUT_DIR="$tmp/out" \
    bash "$PROJECT_ROOT/scripts/build-agy-plugin.sh" 2>&1)"; then
  fail "build-agy-plugin.sh exported an unmapped tier"
fi
[[ "$build_out" == *"no agy tier in AGY_TIER_MAP"* ]] || fail "build refused for the wrong reason: $build_out"

echo "PASS: ork-agy exports $agy_count agents, every tier in inherit|flash_lite|flash|pro"
