#!/bin/bash
# Validate that declared counts match actual component counts
# Usage: validate-counts.sh
#
# Architecture: Single source of truth = filesystem
# Declared skills and agents come from the .claude-plugin/plugin.json description,
# hooks from the .claude-plugin/marketplace.json description
# Actual counts come from counting actual files
#
# Note: Commands were migrated to skills in v4.7.0, so command validation
# is skipped. The user-invocable skills have `user-invocable: true` in frontmatter
# (commit, review-pr, verify, etc.) which are part of the skills count.
# The remaining skills have `user-invocable: false` (internal knowledge modules).
#
# Exit codes:
#   0 - All counts match
#   1 - One or more counts mismatch

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# =============================================================================
# ACTUAL COUNTS (filesystem = source of truth)
# =============================================================================
ACTUAL_SKILLS=$(find "$PROJECT_ROOT/src/skills" -name "SKILL.md" -type f 2>/dev/null | wc -l | tr -d ' ')
ACTUAL_AGENTS=$(find "$PROJECT_ROOT/src/agents" -maxdepth 1 -name "*.md" -type f 2>/dev/null | grep -viE '/(README|INDEX|CONTRIBUTING)\.md$' | wc -l | tr -d ' ')
# Hook counting — delegate to single source of truth
eval "$("$PROJECT_ROOT/bin/count-hooks.sh")"
ACTUAL_HOOKS=$TOTAL

# =============================================================================
# DECLARED COUNTS (plugin.json and marketplace.json descriptions)
# =============================================================================
# Try plugins/ork/plugin.json first (new structure), then fall back to root (old structure)
PLUGIN_JSON="$PROJECT_ROOT/plugins/ork/.claude-plugin/plugin.json"
if [[ ! -f "$PLUGIN_JSON" ]]; then
    PLUGIN_JSON="$PROJECT_ROOT/.claude-plugin/plugin.json"
fi
if [[ ! -f "$PLUGIN_JSON" ]]; then
    echo "ERROR: plugin.json not found at plugins/ork/.claude-plugin/ or .claude-plugin/"
    exit 1
fi

# Extract description and parse counts from it
# Format: "... with N skills (K knowledge + M commands), N agents, N hooks..."
DESCRIPTION=$(jq -r '.description' "$PLUGIN_JSON")

# Parse counts from description using regex
# Skills: "N skills" (total including command-type skills)
DECLARED_SKILLS=$(echo "$DESCRIPTION" | grep -oE '[0-9]+ skills' | head -1 | grep -oE '[0-9]+' || echo "0")
# Agents: "N agents"
DECLARED_AGENTS=$(echo "$DESCRIPTION" | grep -oE '[0-9]+ agents' | head -1 | grep -oE '[0-9]+' || echo "0")
# Hooks: the listing text names no hook count, so it comes from the marketplace
# description. A missing file or count reads as 0 and fails below.
MARKETPLACE_DESCRIPTION=$(jq -r '.description // ""' "$PROJECT_ROOT/.claude-plugin/marketplace.json" 2>/dev/null || echo "")
DECLARED_HOOKS=$(echo "$MARKETPLACE_DESCRIPTION" | grep -oE '[0-9]+ (TypeScript )?hooks' | head -1 | grep -oE '[0-9]+' || echo "0")

# =============================================================================
# VALIDATION
# =============================================================================
ERRORS=0

echo "Validating component counts..."
echo "Source: plugin.json description (skills, agents), marketplace.json description (hooks)"
echo ""

if [[ "$ACTUAL_SKILLS" != "$DECLARED_SKILLS" ]]; then
    echo "❌ Skills: declared $DECLARED_SKILLS, actual $ACTUAL_SKILLS"
    ERRORS=$((ERRORS + 1))
else
    echo "✓ Skills: $ACTUAL_SKILLS (includes command-type skills)"
fi

if [[ "$ACTUAL_AGENTS" != "$DECLARED_AGENTS" ]]; then
    echo "❌ Agents: declared $DECLARED_AGENTS, actual $ACTUAL_AGENTS"
    ERRORS=$((ERRORS + 1))
else
    echo "✓ Agents: $ACTUAL_AGENTS"
fi

if [[ "$ACTUAL_HOOKS" != "$DECLARED_HOOKS" ]]; then
    echo "❌ Hooks: declared $DECLARED_HOOKS, actual $ACTUAL_HOOKS"
    ERRORS=$((ERRORS + 1))
else
    echo "✓ Hooks: $ACTUAL_HOOKS"
fi

echo ""

# =============================================================================
# VERSION DRIFT CHECK (package.json = source of truth)
# =============================================================================
# Ensures all sibling files stay synchronized with package.json version.
# The version is propagated by scripts/stamp-counts.sh during `npm run build`.
check_version() {
    local label="$1"
    local file="$2"
    local actual="$3"
    if [[ "$actual" != "$EXPECTED_VERSION" ]]; then
        echo "Version drift detected: package.json says $EXPECTED_VERSION but $file has $actual"
        ERRORS=$((ERRORS + 1))
    else
        echo "✓ Version $label: $actual"
    fi
}

echo "Validating version sync..."
EXPECTED_VERSION=$(jq -r '.version' "$PROJECT_ROOT/package.json")

# Every version surface below is REQUIRED in this repo (release-please stamps
# all of them). The `[[ -f ]]` guards that follow made a deleted or moved
# surface a silent skip: with all five absent the script printed "Validation
# PASSED: All counts and versions match" (gate-fault-arm audit 2026-09-06).
# Harness manifests (#2528 close-out, 2026-09-06): every plugin manifest a host
# reads, source and built. The first two had no stamper and sat at 9.5.4 while
# package.json said 10.0.0-alpha.8x; scripts/stamp-counts.sh sync_versions()
# now stamps all of them and this gate refuses a tree where any disagrees.
HARNESS_MANIFESTS=(
    manifests/ork-guards.json
    plugins/ork-guards/.claude-plugin/plugin.json
    plugins/ork-guards/plugin.json
    manifests/codex/ork-codex.json
    src/codex/ork-codex/.codex-plugin/plugin.json
    plugins/ork-codex/.codex-plugin/plugin.json
    plugins/ork/.claude-plugin/plugin.json
    plugins/ork/.cursor-plugin/plugin.json
    plugins/ork/plugin.json
    plugin.json
    .devin-plugin/plugin.json
)
for required in pyproject.toml manifests/ork.json .claude-plugin/marketplace.json .release-please-manifest.json CLAUDE.md "${HARNESS_MANIFESTS[@]}"; do
    if [[ ! -f "$PROJECT_ROOT/$required" ]]; then
        echo "MISSING version surface: $required (cannot verify it matches $EXPECTED_VERSION)"
        ERRORS=$((ERRORS + 1))
    fi
done

for hm in "${HARNESS_MANIFESTS[@]}"; do
    if [[ -f "$PROJECT_ROOT/$hm" ]]; then
        check_version "$hm" "$hm" "$(jq -r '.version // "MISSING"' "$PROJECT_ROOT/$hm")"
    fi
done

if [[ -f "$PROJECT_ROOT/pyproject.toml" ]]; then
    PY_VERSION=$(grep -E '^version = ' "$PROJECT_ROOT/pyproject.toml" | head -1 | sed -E 's/^version = "([^"]+)".*/\1/')
    check_version "pyproject.toml" "pyproject.toml" "$PY_VERSION"
fi

if [[ -f "$PROJECT_ROOT/manifests/ork.json" ]]; then
    ORK_VERSION=$(jq -r '.version' "$PROJECT_ROOT/manifests/ork.json")
    check_version "manifests/ork.json" "manifests/ork.json" "$ORK_VERSION"
fi

if [[ -f "$PROJECT_ROOT/.claude-plugin/marketplace.json" ]]; then
    MKT_TOP=$(jq -r '.version' "$PROJECT_ROOT/.claude-plugin/marketplace.json")
    check_version "marketplace.json (top)" ".claude-plugin/marketplace.json" "$MKT_TOP"
    # Since the channel split (#3340), the entry that carries the release
    # version is the one whose ref TRACKS main — ork-alpha — addressed by
    # NAME, not by array position. plugins[0] is the stable channel, pinned to
    # a released tag on purpose; comparing it against package.json fails every
    # release PR by design, which is exactly what happened to the first
    # recomputed #3304. The pin/version agreement of the stable entry has its
    # own guard (tests/schemas/test-alpha-channel.sh).
    MKT_PLUGIN=$(jq -r '[.plugins[] | select(.source.ref? == "main")][0].version // .plugins[0].version' "$PROJECT_ROOT/.claude-plugin/marketplace.json")
    check_version "marketplace.json (tracking entry)" ".claude-plugin/marketplace.json (ref=main entry)" "$MKT_PLUGIN"
fi

if [[ -f "$PROJECT_ROOT/.release-please-manifest.json" ]]; then
    RP_VERSION=$(jq -r '."."' "$PROJECT_ROOT/.release-please-manifest.json")
    check_version ".release-please-manifest.json" ".release-please-manifest.json" "$RP_VERSION"
fi

if [[ -f "$PROJECT_ROOT/CLAUDE.md" ]]; then
    # Capture the prerelease and build-metadata parts too. A bare X.Y.Z capture
    # reads "10.0.0-alpha.1" as "10.0.0", so check_version compares a truncated
    # string against package.json's full one and fails a release that is in
    # fact consistent. `head -1` is fine here: grep has already finished the
    # file, so there is no SIGPIPE race with pipefail.
    CM_VERSION=$(grep -E '\*\*Current\*\*: [0-9]+\.[0-9]+\.[0-9]+' "$PROJECT_ROOT/CLAUDE.md" | head -1 | sed -E 's/.*\*\*Current\*\*: ([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?([+][0-9A-Za-z.-]+)?).*/\1/')
    check_version "CLAUDE.md" "CLAUDE.md" "$CM_VERSION"
fi

echo ""
if [[ $ERRORS -gt 0 ]]; then
    echo "Validation FAILED: $ERRORS mismatches found"
    echo ""
    echo "To fix: Update the plugin.json or marketplace.json description to match actual counts,"
    echo "        or run 'npm run build' to re-propagate the version from package.json."
    exit 1
else
    echo "Validation PASSED: All counts and versions match"
    exit 0
fi
