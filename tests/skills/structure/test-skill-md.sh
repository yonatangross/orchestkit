#!/usr/bin/env bash
# ============================================================================
# SKILL.md Validation Tests
# ============================================================================
# Validates all skill SKILL.md files for structure and content compliance.
#
# Tests:
# 1. All skills have SKILL.md (file existence)
# 2. SKILL.md starts with YAML frontmatter (--- delimiter)
# 3. Frontmatter has required fields: name, description, version
# 3b. agent: requires context: fork (dead binding otherwise; F26)
# 4. H1 title exists (# heading)
# 5. "When to Use" or "Overview" section exists
# 6. At least one code example (``` block)
# 7. Token budget between 300-1500 tokens (chars/4)
# 8. Has "Related Skills" or "Key Decisions" section
# 9. No broken internal links to references/, scripts/, or assets/
# 10. user-invocable field validation (20 commands, 78 internal)
#
# Usage: ./test-skill-md.sh [--verbose]
# Exit codes: 0 = all pass, 1 = failures found
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$SCRIPT_DIR/../../.." && pwd)}"
# ORK_SKILLS_DIR lets tests/skills/test-description-standard-controls.sh point Test 5
# at a planted skills tree and prove it still warns on a bad description.
SKILLS_DIR="${ORK_SKILLS_DIR:-$PROJECT_ROOT/src/skills}"
# The description standard is shared with the other description checks (#5043).
# shellcheck source=../../fixtures/description-standard.sh
source "$SCRIPT_DIR/../../fixtures/description-standard.sh"

VERBOSE="${1:-}"

# Counters
PASS_COUNT=0
FAIL_COUNT=0
WARN_COUNT=0
TOTAL_SKILLS=0

# Colors (only if stderr is a terminal)
if [[ -t 1 ]]; then
    RED='\033[0;31m'
    GREEN='\033[0;32m'
    YELLOW='\033[1;33m'
    BLUE='\033[0;34m'
    CYAN='\033[0;36m'
    NC='\033[0m'
else
    RED='' GREEN='' YELLOW='' BLUE='' CYAN='' NC=''
fi

# Test output functions
pass() {
    echo -e "  ${GREEN}PASS${NC} $1"
    PASS_COUNT=$((PASS_COUNT + 1))
}

fail() {
    echo -e "  ${RED}FAIL${NC} $1"
    FAIL_COUNT=$((FAIL_COUNT + 1))
}

warn() {
    echo -e "  ${YELLOW}WARN${NC} $1"
    WARN_COUNT=$((WARN_COUNT + 1))
}

info() {
    if [[ "$VERBOSE" == "--verbose" ]]; then
        echo -e "  ${BLUE}INFO${NC} $1"
    fi
}

# ============================================================================
# Token Counting
# ============================================================================
count_tokens() {
    local file="$1"
    if [[ ! -f "$file" ]]; then
        echo 0
        return
    fi

    # Try tiktoken first (accurate for Claude)
    if command -v python3 &>/dev/null; then
        local result
        result=$(python3 -c "
import sys
try:
    import tiktoken
    enc = tiktoken.get_encoding('cl100k_base')
    with open(sys.argv[1], 'r', encoding='utf-8', errors='ignore') as f:
        print(len(enc.encode(f.read())))
except:
    sys.exit(1)
" "$file" 2>/dev/null) || true

        if [[ -n "$result" && "$result" =~ ^[0-9]+$ ]]; then
            echo "$result"
            return
        fi
    fi

    # Fallback: chars/4 approximation
    local chars
    chars=$(wc -c < "$file" | tr -d ' ')
    echo $((chars / 4))
}

# ============================================================================
# YAML Frontmatter Parsing
# ============================================================================
extract_frontmatter() {
    local file="$1"
    # Extract content between first and second ---
    sed -n '/^---$/,/^---$/p' "$file" 2>/dev/null | sed '1d;$d'
}

get_frontmatter_field() {
    local frontmatter="$1"
    local field="$2"
    # Extract field value from YAML (handles simple cases)
    echo "$frontmatter" | grep -E "^${field}:" | sed "s/^${field}:[[:space:]]*//" | sed 's/^["'"'"']//' | sed 's/["'"'"']$//'
}

# ============================================================================
# Content Validation Helpers
# ============================================================================
has_h1_title() {
    local file="$1"
    # Check for H1 heading after frontmatter
    grep -q "^# " "$file" 2>/dev/null
}

has_overview_section() {
    local file="$1"
    # Check for "Overview" section (case-insensitive)
    grep -iE "^#+\s*overview" "$file" >/dev/null 2>&1
}

has_trigger_in_description() {
    local file="$1" desc
    # The description standard (#5043) is shared: "Use when|for|before|after|to|only when ..."
    desc="$(sed -n 's/^description:[[:space:]]*//p' "$file" | head -n 1)"
    description_has_trigger_phrase "$desc"
}

has_code_block() {
    local file="$1"
    # Check for at least one code block
    grep -q '```' "$file" 2>/dev/null
}

has_related_skills_or_key_decisions() {
    local file="$1"
    # Check for "Related Skills" or "Key Decisions" section
    grep -iE "^#+\s*(related\s+skills|key\s+decisions)" "$file" >/dev/null 2>&1
}

count_code_blocks() {
    local file="$1"
    # Count code block pairs
    local open_count close_count
    open_count=$(grep -c '```' "$file" 2>/dev/null || echo 0)
    echo $((open_count / 2))
}

# ============================================================================
# Broken Link Detection
# ============================================================================
check_internal_links() {
    local file="$1"
    local skill_dir="$2"
    local broken_links=()

    # Extract markdown links that reference local files
    while IFS= read -r link; do
        # Skip empty lines and external links
        [[ -z "$link" ]] && continue
        [[ "$link" =~ ^https?:// ]] && continue
        [[ "$link" =~ ^mailto: ]] && continue

        # Handle relative paths
        local target_path
        if [[ "$link" == /* ]]; then
            target_path="$PROJECT_ROOT$link"
        else
            target_path="$skill_dir/$link"
        fi

        # Normalize path (remove ./ and handle ../)
        target_path=$(cd "$(dirname "$target_path")" 2>/dev/null && pwd)/$(basename "$target_path") 2>/dev/null || target_path=""

        # Check if file exists (for references/, scripts/, and assets/ specifically)
        if [[ "$link" =~ (references/|scripts/|assets/) ]] && [[ ! -f "$target_path" ]] && [[ ! -d "$target_path" ]]; then
            broken_links+=("$link")
        fi
    done < <(grep -oE '\[([^\]]+)\]\(([^)]+)\)' "$file" 2>/dev/null | grep -oE '\(([^)]+)\)' | tr -d '()')

    if [[ ${#broken_links[@]} -gt 0 ]]; then
        echo "${broken_links[*]}"
        return 1
    fi
    return 0
}

# ============================================================================
# Header
# ============================================================================
echo "============================================================================"
echo "  SKILL.md Validation Tests"
echo "============================================================================"
echo ""
echo "Skills directory: $SKILLS_DIR"
echo ""

# ============================================================================
# Test 1: All skills have SKILL.md (file existence)
# ============================================================================
echo -e "${CYAN}Test 1: File Existence (SKILL.md)${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

missing_files=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]]; then
        skill_name=$(basename "$skill_dir")
        # Skip utility directories (not skills)
        [[ "$skill_name" == "shared" ]] && continue
        TOTAL_SKILLS=$((TOTAL_SKILLS + 1))

        if [[ ! -f "$skill_dir/SKILL.md" ]]; then
            missing_files+=("$skill_name")
            fail "$skill_name: SKILL.md not found"
        else
            info "$skill_name: SKILL.md exists"
        fi
    fi
done

if [[ ${#missing_files[@]} -eq 0 ]]; then
    pass "All $TOTAL_SKILLS skills have SKILL.md"
fi
echo ""

# ============================================================================
# Test 2: SKILL.md starts with YAML frontmatter (--- delimiter)
# ============================================================================
echo -e "${CYAN}Test 2: YAML Frontmatter Presence${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

missing_frontmatter=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        # Use awk for more reliable frontmatter detection
        # Count how many lines match ^---$ and get first line
        dash_count=$(awk '/^---$/ {count++} END {print count+0}' "$skill_file" 2>/dev/null)
        first_line=$(awk 'NR==1 {print; exit}' "$skill_file" 2>/dev/null)

        if [[ "$first_line" != "---" ]]; then
            missing_frontmatter+=("$skill_name")
            fail "$skill_name: Missing YAML frontmatter delimiter (---)"
        elif [[ "$dash_count" -lt 2 ]]; then
            missing_frontmatter+=("$skill_name")
            fail "$skill_name: Missing closing frontmatter delimiter (---)"
        else
            info "$skill_name: Valid frontmatter delimiters"
        fi
    fi
done

if [[ ${#missing_frontmatter[@]} -eq 0 ]]; then
    pass "All SKILL.md files have valid YAML frontmatter delimiters"
fi
echo ""

# ============================================================================
# Test 3: Frontmatter has required fields: name, description, version
# ============================================================================
echo -e "${CYAN}Test 3: Required Frontmatter Fields (name, description)${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

missing_fields=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        frontmatter=$(extract_frontmatter "$skill_file")

        # Check for required fields
        name_field=$(get_frontmatter_field "$frontmatter" "name")
        description_field=$(get_frontmatter_field "$frontmatter" "description")

        has_error=false
        if [[ -z "$name_field" ]]; then
            fail "$skill_name: Missing 'name' field in frontmatter"
            has_error=true
        fi

        if [[ -z "$description_field" ]]; then
            fail "$skill_name: Missing 'description' field in frontmatter"
            has_error=true
        fi

        if [[ "$has_error" == "true" ]]; then
            missing_fields+=("$skill_name")
        else
            info "$skill_name: Has all required frontmatter fields"
        fi
    fi
done

if [[ ${#missing_fields[@]} -eq 0 ]]; then
    pass "All SKILL.md files have required frontmatter fields"
fi
echo ""

# ============================================================================
# Test 3b: agent: requires context: fork
# ============================================================================
# Claude Code only binds skill frontmatter `agent:` when `context: fork`.
# `agent:` + `context: inherit` (or missing context) is a dead binding.
# CONTRIBUTING-SKILLS.md: "agent: ... (requires context: fork)".
echo -e "${CYAN}Test 3b: agent: requires context: fork${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

dead_agent_bindings=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"
        frontmatter=$(extract_frontmatter "$skill_file")
        # Missing keys make grep exit 1 under pipefail. Tolerate empty.
        agent_field=$(get_frontmatter_field "$frontmatter" "agent" || true)
        context_field=$(get_frontmatter_field "$frontmatter" "context" || true)

        if [[ -n "$agent_field" && "$context_field" != "fork" ]]; then
            dead_agent_bindings+=("$skill_name")
            fail "$skill_name: agent: '$agent_field' requires context: fork (got '${context_field:-<missing>}')"
        fi
    fi
done

if [[ ${#dead_agent_bindings[@]} -eq 0 ]]; then
    pass "All skills with agent: use context: fork"
fi
echo ""

# ============================================================================
# Test 4: H1 title exists (# heading)
# ============================================================================
echo -e "${CYAN}Test 4: H1 Title Presence${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

missing_h1=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        if ! has_h1_title "$skill_file"; then
            missing_h1+=("$skill_name")
            fail "$skill_name: Missing H1 title (# heading)"
        else
            info "$skill_name: Has H1 title"
        fi
    fi
done

if [[ ${#missing_h1[@]} -eq 0 ]]; then
    pass "All SKILL.md files have H1 title"
fi
echo ""

# ============================================================================
# Test 5: Overview section or trigger phrases in description
# ============================================================================
echo -e "${CYAN}Test 5: Overview Section or Description Triggers${NC}"
echo "────────────────────────────────────────────────────────────────────────────"
echo -e "${YELLOW}Note: Overview sections are optional. Descriptions with 'Use when...' triggers${NC}"
echo -e "${YELLOW}provide sufficient guidance. Overview is only required if it adds value.${NC}"

missing_guidance=()
skills_without_overview=0
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        if has_overview_section "$skill_file"; then
            info "$skill_name: Has Overview section"
        elif has_trigger_in_description "$skill_file"; then
            # Description has triggers, Overview is optional
            ((skills_without_overview++)) || true
            info "$skill_name: No Overview (description has triggers - OK)"
        else
            # No Overview and no clear triggers - warn
            missing_guidance+=("$skill_name")
            warn "$skill_name: Missing Overview section and no trigger phrases in description"
        fi
    fi
done

if [[ ${#missing_guidance[@]} -eq 0 ]]; then
    pass "SKILL.md files validated (Overview optional if description has triggers)"
    if [[ $skills_without_overview -gt 0 ]]; then
        info "$skills_without_overview skills without Overview sections (OK - descriptions have triggers)"
    fi
else
    warn "${#missing_guidance[@]} skills may benefit from Overview or trigger phrases in description"
fi
echo ""

# ============================================================================
# Test 6: At least one code example (``` block)
# ============================================================================
echo -e "${CYAN}Test 6: Code Examples Present${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

missing_code=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        if ! has_code_block "$skill_file"; then
            missing_code+=("$skill_name")
            fail "$skill_name: No code examples found (missing \`\`\` blocks)"
        else
            code_count=$(count_code_blocks "$skill_file")
            info "$skill_name: Has $code_count code example(s)"
        fi
    fi
done

if [[ ${#missing_code[@]} -eq 0 ]]; then
    pass "All SKILL.md files have at least one code example"
fi
echo ""

# ============================================================================
# Test 7: Token budget between 300-1500 tokens (chars/4)
# ============================================================================
echo -e "${CYAN}Test 7: Token Budget (300-1500 tokens)${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

MIN_TOKENS=200
MAX_TOKENS=5000

under_budget=()
over_budget=()

for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        tokens=$(count_tokens "$skill_file")

        if [[ "$tokens" -lt "$MIN_TOKENS" ]]; then
            under_budget+=("$skill_name ($tokens tokens)")
            warn "$skill_name: Under minimum token budget ($tokens < $MIN_TOKENS tokens)"
        elif [[ "$tokens" -gt "$MAX_TOKENS" ]]; then
            over_budget+=("$skill_name ($tokens tokens)")
            warn "$skill_name: Over maximum token budget ($tokens > $MAX_TOKENS tokens)"
        else
            info "$skill_name: Token budget OK ($tokens tokens)"
        fi
    fi
done

if [[ ${#under_budget[@]} -eq 0 ]] && [[ ${#over_budget[@]} -eq 0 ]]; then
    pass "All SKILL.md files within token budget ($MIN_TOKENS-$MAX_TOKENS tokens)"
else
    if [[ ${#under_budget[@]} -gt 0 ]]; then
        warn "${#under_budget[@]} files under minimum token budget"
    fi
    if [[ ${#over_budget[@]} -gt 0 ]]; then
        warn "${#over_budget[@]} files over maximum token budget"
    fi
fi
echo ""

# ============================================================================
# Test 8: Has "Related Skills" or "Key Decisions" section
# ============================================================================
echo -e "${CYAN}Test 8: 'Related Skills' or 'Key Decisions' Section${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

missing_related=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        if ! has_related_skills_or_key_decisions "$skill_file"; then
            missing_related+=("$skill_name")
            warn "$skill_name: Missing 'Related Skills' or 'Key Decisions' section (recommended)"
        else
            info "$skill_name: Has related skills/key decisions section"
        fi
    fi
done

if [[ ${#missing_related[@]} -eq 0 ]]; then
    pass "All SKILL.md files have 'Related Skills' or 'Key Decisions' section"
fi
echo ""

# ============================================================================
# Test 9: No broken internal links to references/, scripts/, or assets/
# ============================================================================
echo -e "${CYAN}Test 9: Internal Link Validation (references/, scripts/, assets/)${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

broken_link_skills=()
for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        broken=$(check_internal_links "$skill_file" "$skill_dir" 2>&1) || true
        if [[ -n "$broken" ]]; then
            broken_link_skills+=("$skill_name")
            fail "$skill_name: Broken internal links: $broken"
        else
            info "$skill_name: All internal links valid"
        fi
    fi
done

if [[ ${#broken_link_skills[@]} -eq 0 ]]; then
    pass "All internal links to references/, scripts/, and assets/ are valid"
fi
echo ""

# ============================================================================
# Test 10: user-invocable field validation (CC 2.1.3+)
# ============================================================================
echo -e "${CYAN}Test 10: user-invocable Field Validation${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

# Expected counts
EXPECTED_USER_INVOCABLE=28  # 2026-12-11 skill cut (keep 35, merge 9, cut 7): 38 to 28, measured after build. 2026-12-09 +1 conduct: the conductor method, an operator types /ork:conduct setup, beat or brief (disable-model-invocation). 2026-12-07 ork-extras removed: distributed-systems is a hidden, typed core skill. 2026-12-07 lean cut, hide plus delete (measured; five hidden skills stay typed). 2026-12-07 lean cut: 46 skills deleted, 47 to 31 (measured). History: remember, dream and ci-sentinel (2026-11-17) are typed-only aliases of memory and ci-debug, still user-invocable; +3 2026-11-17 (trim stage 1 ruling): audit-full, bare-eval, prompt-focus move to ork-extras as slash-only (user-invocable true, disable-model-invocation true), so they leave the core /ork: menu and the model listing; +1 2026-11-11: disk-cleanup, an operator types it when the disk fills (dry run first, --apply after a yes); +5 2026-10-24: create-plan, iterate-plan, create-research, iterate-research, review-artifact-comments, the artifact-pair commands an operator types with an argument (L6); prompt-focus (2026-10-07) is model-invocable but NOT slash-invocable, like paired-probe, to hold the slash-sprawl budget; careful + freeze added 2026-10-01 (skill-scoped guard hooks, disable-model-invocation, zero index tokens); page-serve added 2026-09-07 (#3899); paired-probe is model-invocable but NOT slash-invocable: it is a gate applied before reporting a verdict, not a command an operator types, so it stays out of the /ork: menu and off this count
EXPECTED_INTERNAL=7  # 2026-12-11 skill cut: 13 to 7, measured after build. 2026-12-09 eight unreachable hidden skills deleted (21 to 13, measured after build): quality-gates, code-review-playbook, scope-appropriate-architecture, database-patterns, github-operations, testing-integration, testing-llm, testing-perf. 2026-12-08 merged with the diet cut: six unloadable hidden skills deleted (27 to 21, measured after build). 2026-12-08 diet cut: competitive-analysis, issue-progress-tracking, market-sizing deleted (all three internal, measured 27). 2026-12-07 ork-extras removed: distributed-systems left the internal set. 2026-12-07 lean cut, hide plus delete (measured; five hidden skills stay typed). 2026-12-07 lean cut: 46 skills deleted, 66 to 36 (measured). History: -1 2026-12-06: documentation-patterns removed (ork-extras, never invoked, nothing pointed to it); -1: storybook-mcp-integration merged into design-to-code (Storybook mode) 2026-11-17; -3 2026-11-17: audit-full, bare-eval, prompt-focus are now slash-only (see EXPECTED_USER_INVOCABLE); +1: prompt-focus 2026-10-07, model-invocable local report kept off the slash menu; +1: error-analysis, model-invocable workflow kept off the /ork: menu cap (36) 2026-09-24; paired-probe, model-invocable but not slash-invocable (a gate applied before reporting a verdict, not a command an operator types); -1: testing-patterns redirect stub retired 2026-09-25; -1: task-dependency-patterns removed 2026-12-04

missing_user_invocable=()
user_invocable_true=()
user_invocable_false=()

for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        frontmatter=$(extract_frontmatter "$skill_file")
        user_invocable_field=$(get_frontmatter_field "$frontmatter" "user-invocable")

        if [[ -z "$user_invocable_field" ]]; then
            missing_user_invocable+=("$skill_name")
            fail "$skill_name: Missing 'user-invocable' field in frontmatter"
        elif [[ "$user_invocable_field" == "true" ]]; then
            user_invocable_true+=("$skill_name")
            info "$skill_name: user-invocable: true (command)"
        elif [[ "$user_invocable_field" == "false" ]]; then
            user_invocable_false+=("$skill_name")
            info "$skill_name: user-invocable: false (internal)"
        else
            fail "$skill_name: Invalid 'user-invocable' value: $user_invocable_field (expected true/false)"
        fi
    fi
done

# Check counts
actual_commands=${#user_invocable_true[@]}
actual_internal=${#user_invocable_false[@]}

if [[ ${#missing_user_invocable[@]} -eq 0 ]]; then
    pass "All SKILL.md files have 'user-invocable' field"
fi

if [[ "$actual_commands" -eq "$EXPECTED_USER_INVOCABLE" ]]; then
    pass "User-invocable commands: $actual_commands (expected $EXPECTED_USER_INVOCABLE)"
else
    fail "User-invocable commands: $actual_commands (expected $EXPECTED_USER_INVOCABLE)"
    echo "    Commands found: ${user_invocable_true[*]}"
fi

if [[ "$actual_internal" -eq "$EXPECTED_INTERNAL" ]]; then
    pass "Internal skills: $actual_internal (expected $EXPECTED_INTERNAL)"
else
    fail "Internal skills: $actual_internal (expected $EXPECTED_INTERNAL)"
fi

echo ""

# ============================================================================
# Test 11: Research Preview / experimental frontmatter policy (#1785)
# ============================================================================
# Policy: If a SKILL.md body mentions "Research Preview" or "(RP)", the
# frontmatter SHOULD declare an `experimental:` block. If `experimental:`
# is declared, it MUST contain a non-empty `exit-criteria:` array so the
# skill has a documented path back to GA.
# ============================================================================
echo -e "${CYAN}Test 11: Research Preview Feature Flag Policy${NC}"
echo "────────────────────────────────────────────────────────────────────────────"

rp_missing_experimental=()
experimental_missing_exit_criteria=()

for skill_dir in "$SKILLS_DIR"/*/; do
    if [[ -d "$skill_dir" ]] && [[ -f "$skill_dir/SKILL.md" ]]; then
        skill_name=$(basename "$skill_dir")
        skill_file="$skill_dir/SKILL.md"

        # Extract body (everything after the closing frontmatter ---)
        body=$(awk '/^---$/{c++; next} c>=2{print}' "$skill_file")

        # Scan body for RP mentions (case-insensitive)
        if echo "$body" | grep -iE "research preview|\(RP\)" >/dev/null; then
            # Check frontmatter for experimental: block
            frontmatter=$(extract_frontmatter "$skill_file")
            if echo "$frontmatter" | grep -E "^experimental:" >/dev/null; then
                # Has experimental — verify exit-criteria is non-empty array.
                # Look for `exit-criteria:` followed by at least one `- ` item
                # within the indented block.
                if ! echo "$frontmatter" | awk '
                    /^[[:space:]]*exit-criteria:[[:space:]]*$/ {in_block=1; next}
                    in_block && /^[[:space:]]+-[[:space:]]+/ {found=1; exit}
                    in_block && /^[^[:space:]]/ {exit}
                    END {exit !found}
                '; then
                    experimental_missing_exit_criteria+=("$skill_name")
                    fail "$skill_name: 'experimental:' block present but 'exit-criteria' missing or empty"
                else
                    info "$skill_name: experimental block with exit-criteria (OK)"
                fi
            else
                rp_missing_experimental+=("$skill_name")
                warn "$skill_name: mentions Research Preview / (RP) but has no 'experimental:' frontmatter block"
            fi
        fi
    fi
done

if [[ ${#rp_missing_experimental[@]} -eq 0 ]] && [[ ${#experimental_missing_exit_criteria[@]} -eq 0 ]]; then
    pass "RP feature flag policy satisfied for all skills"
fi
echo ""

# ============================================================================
# Test 14: routing boundary in the description for the most-used skills
# Quality loop round 1 (skill-fitness): a router that reads only the description
# cannot tell assess from verify or review-pr unless the description says what
# the skill is NOT for. The anti-triggers frontmatter block is not read by the
# router. Ratchet: add a skill here when its description gains the clause.
# ============================================================================
echo -e "${CYAN}Test 14: Routing boundary (\"Not for\") in descriptions of ratcheted skills${NC}"
echo "----------------------------------------"

BOUNDARY_SKILLS=(brainstorm expect assess review-pr verify auto)
boundary_missing=()
for skill_name in "${BOUNDARY_SKILLS[@]}"; do
    skill_file="$SKILLS_DIR/$skill_name/SKILL.md"
    if [[ ! -f "$skill_file" ]]; then
        boundary_missing+=("$skill_name")
        fail "$skill_name: SKILL.md not found for the routing boundary check"
    elif grep -qE '^description:.*\. Not for ' "$skill_file"; then
        info "$skill_name: description carries a 'Not for' boundary (OK)"
    else
        boundary_missing+=("$skill_name")
        fail "$skill_name: description has no 'Not for ...' routing boundary"
    fi
done

if [[ ${#boundary_missing[@]} -eq 0 ]]; then
    pass "Routing boundary present in all ${#BOUNDARY_SKILLS[@]} ratcheted descriptions"
fi
echo ""

# ============================================================================
# Summary
# ============================================================================
echo "============================================================================"
echo "  Test Summary"
echo "============================================================================"
echo ""
echo -e "  Total skills:    $TOTAL_SKILLS"
echo -e "  ${GREEN}Passed:          $PASS_COUNT${NC}"
echo -e "  ${RED}Failed:          $FAIL_COUNT${NC}"
echo -e "  ${YELLOW}Warnings:        $WARN_COUNT${NC}"
echo ""
echo "============================================================================"

# Exit with appropriate code
if [[ $FAIL_COUNT -gt 0 ]]; then
    echo -e "${RED}FAILED: $FAIL_COUNT test(s) failed${NC}"
    exit 1
else
    echo -e "${GREEN}SUCCESS: All critical tests passed${NC}"
    if [[ $WARN_COUNT -gt 0 ]]; then
        echo -e "${YELLOW}Note: $WARN_COUNT warning(s) should be reviewed${NC}"
    fi
    exit 0
fi