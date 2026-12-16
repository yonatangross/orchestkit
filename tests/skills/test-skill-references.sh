#!/usr/bin/env bash
# Test: Validates all skill references in agents exist
# Agents reference skills in frontmatter, those skills must exist

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
AGENTS_DIR="$REPO_ROOT/src/agents"
SKILLS_ROOT="$REPO_ROOT/src/skills"

FAILED=0
CHECKED=0

# A skill exists only as a top-level src/skills/<name>/SKILL.md. A nested
# folder with the same name (for example a retired skill's old
# references/<name>/ directory) does not make the name valid.
skill_exists() {
  local root="$1" name="$2"
  [[ -f "$root/$name/SKILL.md" ]]
}

echo "=== Skill References Test ==="
echo ""

for agent_file in "$AGENTS_DIR"/*.md; do
  agent_name=$(basename "$agent_file" .md)

  case "$agent_name" in
    README|INDEX|CONTRIBUTING) continue ;;
  esac

  # Extract skills from frontmatter (between --- delimiters)
  # Look for lines starting with "  - " after "skills:"
  in_skills=0
  while IFS= read -r line; do
    # Check for end of frontmatter
    if [[ "$line" == "---" && $in_skills -eq 1 ]]; then
      break
    fi

    # Check for skills: section
    if [[ "$line" == "skills:" ]]; then
      in_skills=1
      continue
    fi

    # Check for new section (non-indented line with colon)
    if [[ $in_skills -eq 1 && "$line" =~ ^[a-zA-Z] ]]; then
      in_skills=0
      continue
    fi

    # Extract skill name
    if [[ $in_skills -eq 1 && "$line" =~ ^[[:space:]]*-[[:space:]]+(.*) ]]; then
      skill="${BASH_REMATCH[1]}"
      CHECKED=$((CHECKED + 1))

      if ! skill_exists "$SKILLS_ROOT" "$skill"; then
        echo "FAIL: $agent_name references non-existent skill: $skill"
        FAILED=1
      else
        echo "PASS: $agent_name -> $skill (found)"
      fi
    fi
  done < "$agent_file"
done

# Prose "Skill references" lines in the agent body (Integration section) name skills too.
# They went stale in earlier cuts, so check them the same way. "None ..." is allowed.
for agent_file in "$AGENTS_DIR"/*.md; do
  agent_name=$(basename "$agent_file" .md)
  case "$agent_name" in
    README|INDEX|CONTRIBUTING) continue ;;
  esac

  line=$(grep -m1 -E '^- \*\*Skill references:\*\*' "$agent_file" || true)
  [[ -z "$line" ]] && continue
  names=${line#*:** }
  [[ "$names" == None* ]] && continue

  # Drop parenthesised notes, then split on commas
  names=$(echo "$names" | sed -E 's/\([^)]*\)//g' | tr ',' '\n' | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')
  while IFS= read -r skill; do
    [[ -z "$skill" ]] && continue
    CHECKED=$((CHECKED + 1))
    if ! skill_exists "$SKILLS_ROOT" "$skill"; then
      echo "FAIL: $agent_name Skill references line names non-existent skill: $skill"
      FAILED=1
    else
      echo "PASS: $agent_name Skill references -> $skill (found)"
    fi
  done <<< "$names"
done

# Regression fixture: a retired skill name must fail even when a nested
# directory of that name still exists under another skill's references.
FIXTURE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/skill-refs.XXXXXX")
trap 'rm -rf "$FIXTURE_DIR"' EXIT
mkdir -p "$FIXTURE_DIR/cover/references/testing-e2e"
echo "# cover" > "$FIXTURE_DIR/cover/SKILL.md"
if skill_exists "$FIXTURE_DIR" "testing-e2e"; then
  echo "FAIL: fixture: retired name testing-e2e was accepted via a nested references dir"
  FAILED=1
else
  echo "PASS: fixture: retired name testing-e2e is rejected"
fi
if skill_exists "$FIXTURE_DIR" "cover"; then
  echo "PASS: fixture: real skill cover is accepted"
else
  echo "FAIL: fixture: real skill cover was rejected"
  FAILED=1
fi

echo ""
echo "Checked $CHECKED skill references"
echo ""

if [[ $FAILED -eq 1 ]]; then
  echo "❌ Skill references test FAILED"
  exit 1
else
  echo "✅ All agent skill references are valid"
  exit 0
fi