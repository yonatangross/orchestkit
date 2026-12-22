#!/usr/bin/env bash
# ============================================================================
# Marketplace Plugin Ordering Validation
# ============================================================================
# Validates that plugins are ordered correctly in marketplace.json:
# if plugin A depends on plugin B, B must appear BEFORE A in the list.
#
# v7 unified architecture: ork is the single plugin.
#
# Tests:
# 1. ork must be the first plugin listed
# 2. Dependencies must appear before their dependents
#
# Related: GitHub Issue #252 (Plugin Consolidation)
# Usage: ./test-marketplace-ordering.sh [--verbose]
# Exit codes: 0 = order correct, 1 = ordering violations
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
MANIFESTS_DIR="$PROJECT_ROOT/manifests"
MARKETPLACE_JSON="$PROJECT_ROOT/.claude-plugin/marketplace.json"

VERBOSE="${1:-}"

# Colors
if [[ -t 1 ]]; then
    RED='\033[0;31m'
    GREEN='\033[0;32m'
    YELLOW='\033[1;33m'
    BLUE='\033[0;34m'
    NC='\033[0m'
else
    RED='' GREEN='' YELLOW='' BLUE='' NC=''
fi

TOTAL_CHECKS=0
PASSED_CHECKS=0
FAILED_CHECKS=0

log_pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASSED_CHECKS=$((PASSED_CHECKS + 1)); TOTAL_CHECKS=$((TOTAL_CHECKS + 1)); }
log_fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAILED_CHECKS=$((FAILED_CHECKS + 1)); TOTAL_CHECKS=$((TOTAL_CHECKS + 1)); }
log_info() { [[ "$VERBOSE" == "--verbose" ]] && echo -e "  ${BLUE}[INFO]${NC} $1" || true; }

echo ""
echo "══════════════════════════════════════════════════════════════════════"
echo "  Manifest Integrity: Marketplace Plugin Ordering"
echo "  Dependencies must appear before dependents."
echo "══════════════════════════════════════════════════════════════════════"
echo ""

if [[ ! -f "$MARKETPLACE_JSON" ]]; then
    echo -e "${RED}ERROR:${NC} marketplace.json not found: $MARKETPLACE_JSON"
    exit 1
fi

# Build position map: plugin_name -> index (0-based)
POSITION_MAP=$(mktemp "${TMPDIR:-/tmp}/ork.XXXXXX")
trap 'rm -f "$POSITION_MAP"' EXIT

jq -r '.plugins[].name' "$MARKETPLACE_JSON" | nl -ba -v0 | while read -r idx name; do
    echo "$name|$idx" >> "$POSITION_MAP"
done

get_position() {
    local name="$1"
    grep "^${name}|" "$POSITION_MAP" | cut -d'|' -f2 | tr -d ' '
}

PLUGIN_COUNT=$(jq '.plugins | length' "$MARKETPLACE_JSON")
log_info "Marketplace has $PLUGIN_COUNT plugins"

# ============================================================================
# CHECK 1: ork (primary) must be listed first
# ============================================================================
echo "───────────────────────────────────────────────────────────────"
echo "  Check 1: ork should be first (primary plugin)"
echo "───────────────────────────────────────────────────────────────"

first_plugin=$(jq -r '.plugins[0].name' "$MARKETPLACE_JSON")
if [[ "$first_plugin" == "ork" ]]; then
    log_pass "ork is the first plugin listed"
else
    log_fail "ork should be first but position 0 is '$first_plugin'"
fi

# ============================================================================
# CHECK 2: Dependencies must appear before dependents
# ============================================================================
echo ""
echo "───────────────────────────────────────────────────────────────"
echo "  Check 2: Dependency ordering (deps before dependents)"
echo "───────────────────────────────────────────────────────────────"

ordering_manifests_seen=0
for manifest in "$MANIFESTS_DIR"/*.json; do
    [[ -f "$manifest" ]] || continue
    plugin_name=$(jq -r '.name' "$manifest")

    # Get dependencies array
    deps_count=$(jq -r 'if .dependencies then (.dependencies | length) else 0 end' "$manifest")

    if [[ "$deps_count" -gt 0 ]]; then
        plugin_pos=$(get_position "$plugin_name")

        if [[ -z "$plugin_pos" ]]; then
            log_fail "$plugin_name: not found in marketplace.json"
            continue
        fi

        # Process substitution, NOT `jq | while`: a piped while runs in a
        # subshell, so log_fail's counter never reached the parent and an
        # out-of-order dependency printed [FAIL] and still exited 0
        # (gate-fault-arm audit 2026-09-06).
        while read -r dep; do
            dep_pos=$(get_position "$dep")

            if [[ -z "$dep_pos" ]]; then
                log_fail "$plugin_name: dependency '$dep' not found in marketplace.json"
            elif [[ "$dep_pos" -lt "$plugin_pos" ]]; then
                log_pass "$plugin_name: dependency '$dep' (pos $dep_pos) listed before dependent (pos $plugin_pos)"
            else
                log_fail "$plugin_name (pos $plugin_pos) is listed BEFORE its dependency '$dep' (pos $dep_pos)"
            fi
        done < <(jq -r '.dependencies[]' "$manifest")
    fi
    ordering_manifests_seen=$((ordering_manifests_seen + 1))
done
# An empty manifests/ makes this check inert while checks 1 and 3 still pass,
# so the run went green with the ordering property unexamined
# (gate-fault-arm audit 2026-09-06).
if [[ "${ordering_manifests_seen:-0}" -eq 0 ]]; then
    log_fail "check 2 scanned zero manifests under $MANIFESTS_DIR; ordering was not examined"
fi

# ============================================================================
# CHECK 3: All plugins have consistent versions
# ============================================================================
echo ""
echo "───────────────────────────────────────────────────────────────"
echo "  Check 3: Version consistency across marketplace entries"
echo "───────────────────────────────────────────────────────────────"

# Uniform versions across entries stopped being the invariant with the channel
# split (#3340): on a release branch the tracking entry (ref==main) carries the
# new version while the pinned stable entry deliberately stays at its tag. The
# old all-equal assertion only passed CI because the build's stamp was
# corrupting the pinned entry to match. What actually must hold:
#   - the tracking entry's version equals the top-level marketplace version
#   - pinned entries agree with their pin (guarded by test-alpha-channel.sh)
top_version=$(jq -r '.version' "$MARKETPLACE_JSON")
tracking_version=$(jq -r '[.plugins[] | select(.source.ref? == "main")][0].version // .plugins[0].version' "$MARKETPLACE_JSON")
if [[ "$tracking_version" == "$top_version" ]]; then
    log_pass "Tracking entry matches marketplace version ($top_version)"
else
    log_fail "Tracking entry at $tracking_version but marketplace top-level says $top_version"
fi

# Summary
echo ""
echo "══════════════════════════════════════════════════════════════════════"
echo "  MARKETPLACE ORDERING SUMMARY"
echo "══════════════════════════════════════════════════════════════════════"
echo -e "  Total checks:    ${BLUE}$TOTAL_CHECKS${NC}"
echo -e "  Passed:          ${GREEN}$PASSED_CHECKS${NC}"
echo -e "  Failed:          ${RED}$FAILED_CHECKS${NC}"
echo ""

if [[ "$FAILED_CHECKS" -gt 0 ]]; then
    echo -e "${RED}FAILED${NC} — $FAILED_CHECKS ordering violation(s) found."
    echo "  Dependencies must appear before dependents in marketplace.json."
    echo "  See: https://github.com/yonatangross/orchestkit/issues/252"
    exit 1
else
    echo -e "${GREEN}PASSED${NC} — Marketplace plugin ordering is correct."
    exit 0
fi
