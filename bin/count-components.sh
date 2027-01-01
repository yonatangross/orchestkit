#!/bin/bash
# Count all plugin components dynamically
# Usage: count-components.sh [--json]
#
# Counts:
# - Skills: directories with SKILL.md in src/skills/
# - Agents: .md files in src/agents/
# - Commands: .md files in src/commands/
# - Bundles: entries in marketplace.json plugins array

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Count skills (directories with SKILL.md in src/skills/)
count_skills() {
    if [[ -d "$PROJECT_ROOT/src/skills" ]]; then
        find "$PROJECT_ROOT/src/skills" -name "SKILL.md" -type f 2>/dev/null | wc -l | tr -d ' '
    else
        echo "0"
    fi
}

# Count agents (markdown files in src/agents dir, excluding non-agent docs
# like README.md, INDEX.md, CONTRIBUTING.md — anything that doesn't carry
# agent frontmatter)
count_agents() {
    if [[ -d "$PROJECT_ROOT/src/agents" ]]; then
        find "$PROJECT_ROOT/src/agents" -maxdepth 1 -name "*.md" -type f 2>/dev/null \
            | grep -viE '/(README|INDEX|CONTRIBUTING)\.md$' \
            | wc -l | tr -d ' '
    else
        echo "0"
    fi
}

# Count commands (markdown files in src/commands dir)
count_commands() {
    if [[ -d "$PROJECT_ROOT/src/commands" ]]; then
        find "$PROJECT_ROOT/src/commands" -name "*.md" -type f 2>/dev/null | wc -l | tr -d ' '
    else
        echo "0"
    fi
}

# Count plugin bundles
count_bundles() {
    local marketplace_file="$PROJECT_ROOT/.claude-plugin/marketplace.json"
    if [[ -f "$marketplace_file" ]]; then
        local result
        result=$(jq '.plugins | length // 0' "$marketplace_file" 2>/dev/null) || result="0"
        echo "${result:-0}"
    else
        echo "0"
    fi
}

# Get counts
SKILLS=$(count_skills)
AGENTS=$(count_agents)
COMMANDS=$(count_commands)
BUNDLES=$(count_bundles)

# Output
if [[ "${1:-}" == "--json" ]]; then
    jq -n \
        --argjson skills "$SKILLS" \
        --argjson agents "$AGENTS" \
        --argjson commands "$COMMANDS" \
        --argjson bundles "$BUNDLES" \
        '{
            skills: $skills,
            agents: $agents,
            commands: $commands,
            bundles: $bundles
        }'
else
    echo "Component Counts:"
    echo "================="
    echo "Skills:       $SKILLS"
    echo "Agents:       $AGENTS"
    echo "Commands:     $COMMANDS"
    echo "Bundles:      $BUNDLES"
fi