#!/usr/bin/env bash
# =============================================================================
# Test: Plugin Structure Compliance
# =============================================================================
# Validates that the OrchestKit plugin follows Claude Code plugin standards:
# 1. no plugin ships hooks: no hooks folder and no hooks key (none since 13.0.0)
# 2. plugin.json has its metadata, marketplace.json its source paths
# 3. src/ and plugins/ hold the same skills and agents
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

PASS=0
FAIL=0
WARN=0

pass() {
    echo -e "${GREEN}✓${NC} $1"
    PASS=$((PASS + 1))
}

fail() {
    echo -e "${RED}✗${NC} $1"
    FAIL=$((FAIL + 1))
}

warn() {
    echo -e "${YELLOW}⚠${NC} $1"
    WARN=$((WARN + 1))
}

echo "=========================================="
echo "Plugin Structure Compliance Test"
echo "=========================================="
echo ""

# -----------------------------------------------------------------------------
# Test 1: no hooks ship
# -----------------------------------------------------------------------------
echo "Test 1: no hooks ship"
if NO_HOOKS=$(bash "$PROJECT_ROOT/scripts/ci/check-no-hooks.sh" 2>&1); then
    pass "no hook in any manifest, plugin folder, skill or agent"
else
    fail "a hook came back: $NO_HOOKS"
fi

# -----------------------------------------------------------------------------
# Test 2: .claude-plugin/plugin.json does NOT have inline hooks
# -----------------------------------------------------------------------------
echo ""
echo "Test 2: plugins/ork/.claude-plugin/plugin.json does NOT have inline hooks"
PLUGIN_JSON="$PROJECT_ROOT/plugins/ork/.claude-plugin/plugin.json"
if [[ -f "$PLUGIN_JSON" ]]; then
    # Check if hooks field exists and has content
    if jq -e '.hooks' "$PLUGIN_JSON" >/dev/null 2>&1; then
        HOOKS_COUNT=$(jq '.hooks | keys | length' "$PLUGIN_JSON" 2>/dev/null || echo "0")
        if [[ "$HOOKS_COUNT" -gt 0 ]]; then
            fail "plugin.json has inline hooks ($HOOKS_COUNT types) - OrchestKit ships no hooks"
        else
            pass "plugin.json hooks field is empty (acceptable)"
        fi
    else
        pass "plugin.json has no inline hooks"
    fi
else
    fail "plugin.json not found"
fi

# -----------------------------------------------------------------------------
# Test 3: plugin.json has required metadata fields
# -----------------------------------------------------------------------------
echo ""
echo "Test 3: plugin.json has required metadata fields"
if [[ -f "$PLUGIN_JSON" ]]; then
    for field in name version description author; do
        if jq -e ".$field" "$PLUGIN_JSON" >/dev/null 2>&1; then
            pass "plugin.json has '$field' field"
        else
            fail "plugin.json missing '$field' field"
        fi
    done
else
    fail "Cannot validate - file missing"
fi

# -----------------------------------------------------------------------------
# Test 4: Sub-plugins do NOT have hooks
# -----------------------------------------------------------------------------
echo ""
echo "Test 4: Sub-plugins do NOT have inline hooks"
PLUGINS_DIR="$PROJECT_ROOT/plugins"
if [[ -d "$PLUGINS_DIR" ]]; then
    SUBPLUGIN_HOOK_VIOLATIONS=0
    for subplugin_json in "$PLUGINS_DIR"/ork-*/.claude-plugin/plugin.json; do
        if [[ -f "$subplugin_json" ]]; then
            SUBPLUGIN_NAME=$(dirname "$(dirname "$subplugin_json")" | xargs basename)
            if jq -e '.hooks' "$subplugin_json" >/dev/null 2>&1; then
                HOOKS_COUNT=$(jq '.hooks | keys | length' "$subplugin_json" 2>/dev/null || echo "0")
                if [[ "$HOOKS_COUNT" -gt 0 ]]; then
                    fail "$SUBPLUGIN_NAME has inline hooks - sub-plugins should NOT have hooks"
                    SUBPLUGIN_HOOK_VIOLATIONS=$((SUBPLUGIN_HOOK_VIOLATIONS + 1))
                fi
            fi
        fi
    done
    if [[ "$SUBPLUGIN_HOOK_VIOLATIONS" -eq 0 ]]; then
        pass "No sub-plugins have inline hooks"
    fi
else
    warn "plugins/ directory not found"
fi

# -----------------------------------------------------------------------------
# Test 5: marketplace.json references correct source paths
# -----------------------------------------------------------------------------
echo ""
echo "Test 5: marketplace.json validation"
MARKETPLACE_JSON="$PROJECT_ROOT/.claude-plugin/marketplace.json"
if [[ -f "$MARKETPLACE_JSON" ]]; then
    # Check main ork plugin source. The invariant this test protects is "the
    # entry resolves plugins/ork, never the repo root" (a root source triggers
    # auto-install of everything). Since the alpha-channel split (#3340) the
    # source is an OBJECT — {"source":"git-subdir", url, path, ref} — where the
    # same invariant lives in .path, so assert it per shape instead of
    # string-comparing the whole field. The file's existence is guarded by the
    # enclosing -f check, so jq failures here should be loud, not silenced.
    ORK_SOURCE_TYPE=$(jq -r '.plugins[] | select(.name == "ork") | .source | type' "$MARKETPLACE_JSON")
    if [[ "$ORK_SOURCE_TYPE" == "object" ]]; then
        ORK_PATH=$(jq -r '.plugins[] | select(.name == "ork") | .source.path // empty' "$MARKETPLACE_JSON")
        if [[ "$ORK_PATH" == "plugins/ork" ]]; then
            pass "Main ork plugin resolves plugins/ork (remote source, path field)"
        elif [[ -z "$ORK_PATH" || "$ORK_PATH" == "." || "$ORK_PATH" == "./" ]]; then
            fail "Main ork plugin remote source resolves the repo root - this causes auto-install! Set path to plugins/ork"
        else
            fail "Main ork plugin has incorrect source path: $ORK_PATH (expected plugins/ork)"
        fi
    else
        ORK_SOURCE=$(jq -r '.plugins[] | select(.name == "ork") | .source' "$MARKETPLACE_JSON")
        if [[ "$ORK_SOURCE" == "./plugins/ork" ]]; then
            pass "Main ork plugin has correct source (./plugins/ork)"
        elif [[ "$ORK_SOURCE" == "./" ]]; then
            fail "Main ork plugin uses root source (./) - this causes auto-install! Use ./plugins/ork"
        else
            fail "Main ork plugin has incorrect source: $ORK_SOURCE (expected ./plugins/ork)"
        fi
    fi
else
    fail "marketplace.json not found"
fi

# -----------------------------------------------------------------------------
# Test 6: src/ vs plugins/ sync validation
# -----------------------------------------------------------------------------
echo ""
echo "Test 6: src/ vs plugins/ sync validation"

# Compare skill NAME sets, not counts (#4936). Core ships all of src/skills.
skill_names() {
    local dir="$1" d
    for d in "$dir"/*/; do
        [[ -f "${d}SKILL.md" ]] && basename "$d"
    done | LC_ALL=C sort
}
count_lines() { printf '%s\n' "$1" | sed '/^$/d' | wc -l | tr -d ' '; }
SRC_NAMES=$(skill_names "$PROJECT_ROOT/src/skills")
PLUGIN_NAMES=$(skill_names "$PROJECT_ROOT/plugins/ork/skills")
SRC_SKILLS=$(count_lines "$SRC_NAMES")
PLUGIN_SKILLS=$(count_lines "$PLUGIN_NAMES")

if [[ -z "$SRC_NAMES" || -z "$PLUGIN_NAMES" ]]; then
    # A failed read must not look like an empty-equals-empty pass.
    fail "Skill sync could not read its inputs: src=$SRC_SKILLS plugins/ork=$PLUGIN_SKILLS"
else
    MISSING_CORE=$(comm -23 <(printf '%s\n' "$SRC_NAMES") <(printf '%s\n' "$PLUGIN_NAMES") | tr '\n' ' ')
    EXTRA_CORE=$(comm -13 <(printf '%s\n' "$SRC_NAMES") <(printf '%s\n' "$PLUGIN_NAMES") | tr '\n' ' ')
    if [[ -z "$MISSING_CORE" && -z "$EXTRA_CORE" ]]; then
        pass "Skills in sync: plugins/ork/ ($PLUGIN_SKILLS) = src/ ($SRC_SKILLS)"
    else
        fail "Skills out of sync: plugins/ork/ lacks [${MISSING_CORE}] and wrongly ships [${EXTRA_CORE}] - run 'npm run build'"
    fi
fi

# Count agents — manifest may use "all" or an explicit array
MANIFEST_AGENTS_TYPE=$(jq -r '.agents | type' "$PROJECT_ROOT/manifests/ork.json" 2>/dev/null)
if [[ "$MANIFEST_AGENTS_TYPE" == "string" ]]; then
    # "all" mode — src/ count should match plugins/
    # Exclude README.md / INDEX.md / CONTRIBUTING.md (mirror stamp-counts.sh agent-counting rule)
    EXPECTED_AGENTS=$(find "$PROJECT_ROOT/src/agents" -name "*.md" -type f 2>/dev/null \
      | grep -viE '/(README|INDEX|CONTRIBUTING)\.md$' | wc -l | tr -d ' ')
else
    # Array mode — manifest lists which agents ship
    EXPECTED_AGENTS=$(jq -r '.agents | length' "$PROJECT_ROOT/manifests/ork.json" 2>/dev/null)
fi
# Plug count: same exclusion to be symmetric (build doesn't copy these anyway, but be safe).
PLUGIN_AGENTS=$(find "$PROJECT_ROOT/plugins/ork/agents" -name "*.md" -type f 2>/dev/null \
  | grep -viE '/(README|INDEX|CONTRIBUTING)\.md$' | wc -l | tr -d ' ')

if [[ "$EXPECTED_AGENTS" -eq "$PLUGIN_AGENTS" ]]; then
    pass "Agents in sync: manifest expects $EXPECTED_AGENTS, plugins/ork/ has $PLUGIN_AGENTS"
else
    fail "Agents out of sync: manifest expects $EXPECTED_AGENTS, plugins/ork/ has $PLUGIN_AGENTS - run 'npm run build'"
fi

# -----------------------------------------------------------------------------
# Test 7: Required folder structure
# -----------------------------------------------------------------------------
echo ""
echo "Test 7: Required folder structure"

REQUIRED_DIRS=(
    "src/skills"
    "src/agents"
    "plugins/ork/.claude-plugin"
    "plugins/ork/skills"
    "plugins/ork/agents"
)

for dir in "${REQUIRED_DIRS[@]}"; do
    if [[ -d "$PROJECT_ROOT/$dir" ]]; then
        pass "Directory exists: $dir"
    else
        fail "Missing directory: $dir"
    fi
done

# -----------------------------------------------------------------------------
# Test 8: Plugin-specific structure
# -----------------------------------------------------------------------------
echo ""
echo "Test 8: All plugins have valid structure"

for plugin_dir in "$PROJECT_ROOT/plugins"/*/; do
    if [[ -d "$plugin_dir" ]]; then
        PLUGIN_NAME=$(basename "$plugin_dir")

        # Claude and Codex have distinct plugin manifests. A host-native
        # adapter must satisfy its own manifest contract, not a Claude-only one.
        if [[ -f "$plugin_dir.claude-plugin/plugin.json" ]]; then
            # Validate plugin.json is valid JSON
            if jq empty "$plugin_dir.claude-plugin/plugin.json" 2>/dev/null; then
                pass "$PLUGIN_NAME: valid plugin.json"
            else
                fail "$PLUGIN_NAME: invalid JSON in plugin.json"
            fi

            # Check description contains counts
            DESC=$(jq -r '.description // ""' "$plugin_dir.claude-plugin/plugin.json" 2>/dev/null)
            if echo "$DESC" | grep -E '[0-9]+ skills' >/dev/null; then
                pass "$PLUGIN_NAME: description has skill count"
            elif [[ ! -d "$plugin_dir/skills" ]]; then
                pass "$PLUGIN_NAME: ships no skills and claims none"
            else
                warn "$PLUGIN_NAME: description missing skill count"
            fi
        else
            if [[ -f "$plugin_dir/.codex-plugin/plugin.json" ]]; then
                if jq empty "$plugin_dir/.codex-plugin/plugin.json" 2>/dev/null; then
                    pass "$PLUGIN_NAME: valid Codex plugin manifest"
                else
                    fail "$PLUGIN_NAME: invalid JSON in Codex plugin manifest"
                fi
            elif [[ -f "$plugin_dir/.cursor-plugin/plugin.json" ]]; then
                if jq empty "$plugin_dir/.cursor-plugin/plugin.json" 2>/dev/null; then
                    pass "$PLUGIN_NAME: valid Cursor plugin manifest"
                else
                    fail "$PLUGIN_NAME: invalid JSON in Cursor plugin manifest"
                fi
            elif [[ "$PLUGIN_NAME" == "ork-agy" && -f "$plugin_dir/plugin.json" ]]; then
                # Antigravity export: Agent Plugins root manifest, no host subdirectory.
                if jq empty "$plugin_dir/plugin.json" > /dev/null; then
                    pass "$PLUGIN_NAME: valid Antigravity plugin manifest"
                else
                    fail "$PLUGIN_NAME: invalid JSON in Antigravity plugin manifest"
                fi
            else
                fail "$PLUGIN_NAME: missing host plugin manifest"
            fi
        fi
    fi
done

# -----------------------------------------------------------------------------
# Summary
# -----------------------------------------------------------------------------
echo ""
echo "=========================================="
echo "Test Summary"
echo "=========================================="
echo -e "${GREEN}Passed:${NC} $PASS"
echo -e "${RED}Failed:${NC} $FAIL"
echo -e "${YELLOW}Warnings:${NC} $WARN"
echo ""

if [[ "$FAIL" -gt 0 ]]; then
    echo -e "${RED}FAILED${NC}: $FAIL test(s) failed"
    echo ""
    echo "Fix these issues to ensure Claude Code compliance:"
    echo "1. OrchestKit ships no hooks (scripts/ci/check-no-hooks.sh)"
    echo "2. plugin.json should only contain metadata (name, version, author, etc.)"
    exit 1
else
    echo -e "${GREEN}PASSED${NC}: All tests passed"
    exit 0
fi
