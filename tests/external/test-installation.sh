#!/bin/bash
# test-installation.sh - External installation validation tests
# Part of OrchestKit Claude Plugin comprehensive test suite
# CC 2.1.7 Compliant
#
# Tests plugin installation in various repo types:
# - Empty repo (fresh git init)
# - Existing .claude/ repo
# - Various tech stacks
#
# These tests validate that the plugin works correctly when installed
# in repositories OTHER than the plugin repo itself.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Test counters
TESTS_RUN=0
TESTS_PASSED=0
TESTS_FAILED=0
TESTS_SKIPPED=0

# Temp directory for test repos
TEST_TEMP_DIR=""

# =============================================================================
# Setup / Teardown
# =============================================================================

setup() {
    TEST_TEMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1
    echo "Test temp directory: $TEST_TEMP_DIR"
}

teardown() {
    if [[ -n "$TEST_TEMP_DIR" && -d "$TEST_TEMP_DIR" ]]; then
        rm -rf "$TEST_TEMP_DIR"
    fi
}

trap teardown EXIT

# =============================================================================
# Test Helper Functions
# =============================================================================

test_start() {
    local name="$1"
    echo -n "  ○ $name... "
    TESTS_RUN=$((TESTS_RUN + 1))
}

test_pass() {
    echo -e "\033[0;32mPASS\033[0m"
    TESTS_PASSED=$((TESTS_PASSED + 1))
}

test_fail() {
    local reason="${1:-}"
    echo -e "\033[0;31mFAIL\033[0m"
    [[ -n "$reason" ]] && echo "    └─ $reason"
    TESTS_FAILED=$((TESTS_FAILED + 1))
}

test_skip() {
    local reason="${1:-}"
    echo -e "\033[1;33mSKIP\033[0m"
    [[ -n "$reason" ]] && echo "    └─ $reason"
    TESTS_SKIPPED=$((TESTS_SKIPPED + 1))
}

# Create a minimal test repo
create_test_repo() {
    local name="$1"
    local repo_dir="$TEST_TEMP_DIR/$name"

    mkdir -p "$repo_dir"
    cd "$repo_dir"
    git init -q
    git config user.email fixture@example.invalid
    git config user.name Fixture
    git config commit.gpgsign false
    echo "# Test Repo: $name" > README.md
    git add README.md
    git commit -q -m "Initial commit"

    echo "$repo_dir"
}

# Simulate plugin installation (what /plugin install would do)
install_plugin_to_repo() {
    local repo_dir="$1"

    # Set up environment as CC would
    export CLAUDE_PROJECT_DIR="$repo_dir"
    export CLAUDE_PLUGIN_ROOT="$PLUGIN_ROOT"
}

# =============================================================================
# Test: Empty Repo Installation
# =============================================================================

# Count direct <dir>/<skill>/SKILL.md files only. Nested reference files that
# happen to be named SKILL.md do not count as skills.
count_skill_files() {
    local dir="$1"
    find "$dir" -mindepth 2 -maxdepth 2 -type f -name SKILL.md 2>/dev/null | wc -l | tr -d ' '
}

# Read the approved skill count from <root>/manifests/ork.json. The manifest
# description starts with "N skills, ..." (stamped by scripts/stamp-counts.sh).
# Prints the number, or nothing when it cannot be read.
expected_skill_count() {
    local root="$1"
    jq -r '(.description // "") | capture("(?<n>[0-9]+) skills") | .n' \
        "$root/manifests/ork.json" 2>/dev/null
}

# Require the exact approved count in BOTH src/skills and plugins/ork/skills.
# Returns 0 on success; on failure prints the reason and returns 1.
check_skill_counts() {
    local root="$1"
    local expected
    expected=$(expected_skill_count "$root")
    if [[ -z "$expected" ]]; then
        echo "Could not read the skill count from manifests/ork.json"
        return 1
    fi

    local dir found rc=0
    for dir in "$root/src/skills" "$root/plugins/ork/skills"; do
        if [[ ! -d "$dir" ]]; then
            echo "Missing skills directory: ${dir#"$root"/}"
            rc=1
            continue
        fi
        found=$(count_skill_files "$dir")
        if [[ "$found" -ne "$expected" ]]; then
            echo "Expected exactly $expected skills in ${dir#"$root"/} (manifests/ork.json), found $found"
            rc=1
        fi
    done
    return $rc
}

test_empty_repo_skills_discoverable() {
    test_start "skills discoverable from plugin root"

    local reason
    if reason=$(check_skill_counts "$PLUGIN_ROOT"); then
        test_pass
    else
        test_fail "$reason"
    fi
}

# Regression: a skill missing from the package must fail the count check even
# when src/skills still matches. Builds a temp copy, drops one packaged skill.
test_skill_count_catches_missing_packaged_skill() {
    test_start "skill count fails when a packaged skill is missing"

    local root="$TEST_TEMP_DIR/skill-count-fixture"
    mkdir -p "$root/manifests" "$root/src/skills" "$root/plugins/ork/skills"
    cp "$PLUGIN_ROOT/manifests/ork.json" "$root/manifests/ork.json"

    local skill name
    for skill in "$PLUGIN_ROOT"/src/skills/*/SKILL.md; do
        name=$(basename "$(dirname "$skill")")
        mkdir -p "$root/src/skills/$name" "$root/plugins/ork/skills/$name"
        cp "$skill" "$root/src/skills/$name/SKILL.md"
        cp "$skill" "$root/plugins/ork/skills/$name/SKILL.md"
    done

    # Sanity: the untouched copy passes, so the failure below is the removal.
    if ! check_skill_counts "$root" >/dev/null; then
        test_fail "Fixture copy should pass before a skill is removed"
        return
    fi

    local victim
    victim=$(basename "$(dirname "$(ls "$root"/plugins/ork/skills/*/SKILL.md | head -1)")")
    rm -f "$root/plugins/ork/skills/$victim/SKILL.md"

    local reason
    if reason=$(check_skill_counts "$root"); then
        test_fail "Removing packaged skill '$victim' should fail the count check"
    elif [[ "$reason" == *"plugins/ork/skills"* ]]; then
        test_pass
    else
        test_fail "Failed for the wrong reason: $reason"
    fi
}

test_empty_repo_agents_available() {
    test_start "agents available from plugin root"

    # Check agents exist (check multiple locations: src/, plugins/ork/, or flat)
    local agent_count=0
    for path in "$PLUGIN_ROOT/src/agents" "$PLUGIN_ROOT/plugins/ork/agents" "$PLUGIN_ROOT/agents"; do
        if [[ -d "$path" ]]; then
            agent_count=$(find "$path" -name "*.md" 2>/dev/null | wc -l | tr -d ' ')
            if [[ "$agent_count" -ge 20 ]]; then
                break
            fi
        fi
    done

    if [[ "$agent_count" -ge 20 ]]; then
        test_pass
    else
        test_fail "Expected 20+ agents, found $agent_count"
    fi
}

# =============================================================================
# Test: Repo with Existing .claude/
# =============================================================================

test_existing_claude_no_conflict() {
    test_start "plugin doesn't conflict with existing .claude/"

    local repo_dir
    repo_dir=$(create_test_repo "existing-claude")

    # Create existing .claude structure
    mkdir -p "$repo_dir/.claude/context"
    echo '{"version":"1.0"}' > "$repo_dir/.claude/context/identity.json"

    install_plugin_to_repo "$repo_dir"

    # The original file is still there, unchanged
    if [[ "$(cat "$repo_dir/.claude/context/identity.json" 2>/dev/null)" == '{"version":"1.0"}' ]]; then
        test_pass
    else
        test_fail "Plugin should not overwrite existing files"
    fi
}

# =============================================================================
# Run All Tests
# =============================================================================

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  External Installation Tests"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""

# Setup
setup

echo "▶ Empty Repo Installation"
echo "────────────────────────────────────────"
test_empty_repo_skills_discoverable
test_skill_count_catches_missing_packaged_skill
test_empty_repo_agents_available

echo ""
echo "▶ Existing .claude/ Repo"
echo "────────────────────────────────────────"
test_existing_claude_no_conflict

echo ""
echo "════════════════════════════════════════════════════════════════════════════════"
echo "  TEST SUMMARY"
echo "════════════════════════════════════════════════════════════════════════════════"
echo ""
echo "  Total:   $TESTS_RUN"
echo "  Passed:  $TESTS_PASSED"
echo "  Failed:  $TESTS_FAILED"
echo "  Skipped: $TESTS_SKIPPED"
echo ""

if [[ $TESTS_FAILED -eq 0 ]]; then
    echo -e "  \033[0;32mALL TESTS PASSED!\033[0m"
    exit 0
else
    echo -e "  \033[0;31mSOME TESTS FAILED\033[0m"
    exit 1
fi