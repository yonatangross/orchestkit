#!/bin/bash
# Plugin Installation Validation Tests
# Ensures OrchestKit plugin structure is correct for Claude Code plugin system
# Updated for CC 2.1.7 flat skills structure + build system (#228)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${SCRIPT_DIR}/../.."

# With build system (#228), source is in src/, built plugins in plugins/
# For installation validation, we check the source directories
SRC_ROOT="${PROJECT_ROOT}/src"
PLUGIN_ROOT="${PROJECT_ROOT}/plugins/ork"

TESTS_PASSED=0
TESTS_FAILED=0

# Colors
RED=$'\033[0;31m'
GREEN=$'\033[0;32m'
YELLOW=$'\033[1;33m'
NC=$'\033[0m'

pass() {
  echo -e "${GREEN}PASS${NC}: $1"
  TESTS_PASSED=$((TESTS_PASSED + 1))
}

fail() {
  echo -e "${RED}FAIL${NC}: $1"
  TESTS_FAILED=$((TESTS_FAILED + 1))
}

warn() {
  echo -e "${YELLOW}WARN${NC}: $1"
}

echo "=============================================="
echo "  OrchestKit Plugin Installation Validation"
echo "=============================================="
echo ""

# =============================================================================
# Test 1: Source directories exist (src/ is single source of truth)
# =============================================================================
echo "--- Test 1: Source directories exist ---"

# Build system (#228): source in src/, built plugins in plugins/
if [[ -d "$SRC_ROOT/skills" ]]; then
  pass "src/skills directory exists"
else
  fail "src/skills directory missing"
fi

if [[ -d "$SRC_ROOT/agents" ]]; then
  pass "src/agents directory exists"
else
  fail "src/agents directory missing"
fi

echo ""

# =============================================================================
# Test 2: Plugin manifest exists (marketplace architecture)
# =============================================================================
echo "--- Test 2: Plugin manifest ---"

# New marketplace architecture: plugin.json is at plugins/ork/.claude-plugin/plugin.json
# Root .claude-plugin/ only contains marketplace.json
PLUGIN_JSON="$PLUGIN_ROOT/.claude-plugin/plugin.json"

if [[ -f "$PLUGIN_JSON" ]]; then
  pass "plugins/ork/.claude-plugin/plugin.json exists"

  # Validate JSON structure
  if jq -e '.name' "$PLUGIN_JSON" > /dev/null 2>&1; then
    pass "plugin.json has 'name' field"
  else
    fail "plugin.json missing 'name' field"
  fi

  if jq -e '.version' "$PLUGIN_JSON" > /dev/null 2>&1; then
    pass "plugin.json has 'version' field"
  else
    fail "plugin.json missing 'version' field"
  fi
else
  fail "plugins/ork/.claude-plugin/plugin.json missing (required for plugin system)"
fi

# Verify marketplace.json exists at project root
if [[ -f "$PROJECT_ROOT/.claude-plugin/marketplace.json" ]]; then
  pass ".claude-plugin/marketplace.json exists"
else
  fail ".claude-plugin/marketplace.json missing"
fi

echo ""

# =============================================================================
# Test 3: No hooks ship (retired in 13.0.0)
# =============================================================================
echo "--- Test 3: No hooks ---"

if NO_HOOKS=$(bash "$SRC_ROOT/../scripts/ci/check-no-hooks.sh" 2>&1); then
  pass "no plugin, skill or agent carries hooks"
else
  fail "a hook came back: $NO_HOOKS"
fi
echo ""

# =============================================================================
# Test 4: Skills are discoverable (CC 2.1.7 flat structure)
# =============================================================================
echo "--- Test 4: Skill discovery (CC 2.1.7 flat structure) ---"

# CC 2.1.7 flat structure: src/skills/<skill-name>/SKILL.md
SKILL_COUNT=$(find -L "$SRC_ROOT/skills" -maxdepth 2 -name "SKILL.md" 2>/dev/null | wc -l | tr -d ' ')
if [[ "$SKILL_COUNT" -gt 0 ]]; then
  pass "Found $SKILL_COUNT skills with SKILL.md (CC 2.1.7 flat structure)"
else
  fail "No skills found with SKILL.md in CC 2.1.7 structure"
fi

# Check a few key skills exist in flat structure
skill_exists() {
  local skill_name="$1"
  [[ -f "$SRC_ROOT/skills/${skill_name}/SKILL.md" ]]
}

for skill in commit setup review-pr implement verify; do  # configure and explore were removed in the 2026-12-11 skill cut
  if skill_exists "$skill"; then
    pass "Core skill '$skill' exists"
  else
    fail "Core skill '$skill' missing"
  fi
done

echo ""

# =============================================================================
# Test 7: Plugin manifest version valid
# =============================================================================
echo "--- Test 7: Version validation ---"

PLUGIN_VERSION=$(jq -r '.version' "$PLUGIN_ROOT/.claude-plugin/plugin.json" 2>/dev/null || echo "")

if [[ -n "$PLUGIN_VERSION" && "$PLUGIN_VERSION" != "null" ]]; then
  # Validate semver format (basic check)
  # Full semver 2.0.0, prerelease and build metadata included. The bare
  # X.Y.Z form rejected 10.0.0-alpha and failed the first v10 release PR —
  # the same defect as plugin-validation.yml:229, fixed in #3337.
  if [[ "$PLUGIN_VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$ ]]; then
    pass "Version valid: $PLUGIN_VERSION"
  else
    fail "Version format invalid: $PLUGIN_VERSION (expected semver)"
  fi
else
  fail "Could not read version from .claude-plugin/plugin.json"
fi

echo ""

# =============================================================================
# Summary
# =============================================================================
echo "=============================================="
echo "  Test Results"
echo "=============================================="
echo "  Passed: $TESTS_PASSED"
echo "  Failed: $TESTS_FAILED"
echo "=============================================="
echo ""

if [[ "$TESTS_FAILED" -gt 0 ]]; then
  echo -e "${RED}Plugin installation validation FAILED${NC}"
  echo "Fix the above issues to ensure the plugin works when installed via /plugin install"
  exit 1
else
  echo -e "${GREEN}Plugin installation validation PASSED${NC}"
  exit 0
fi