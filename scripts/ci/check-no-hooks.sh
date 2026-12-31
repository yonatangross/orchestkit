#!/usr/bin/env bash
# OrchestKit ships no hooks since 13.0.0. This fails when one comes back.
#
#   check-no-hooks.sh [repo root]
#
# Refused:
#   - a tracked file under src/hooks/ or plugins/<name>/hooks/, and the
#     manifest of the retired guards plugin;
#   - a hooks folder in a built plugins/ork* package (a CI job may build first);
#   - a `hooks` key in a plugin manifest, source or built;
#   - a `hooks:` key in the frontmatter of a skill or an agent.
# mods/ are separate plugins with their own function hooks and are not read here.
# Leftovers git does not track (an old src/hooks/node_modules) are ignored.
set -euo pipefail

root="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
cd "$root"
found=0
refuse() {
  echo "FAIL: $1"
  found=$((found + 1))
}

# A file deleted in the working tree but not yet staged is already gone.
tracked="$(git -c core.quotePath=false ls-files -- src/hooks 'plugins/*/hooks/*' manifests/ork-guards.json)"
while IFS= read -r path; do
  if [[ -n "$path" && -e "$path" ]]; then refuse "tracked hook file: $path"; fi
done <<< "$tracked"

manifests=0
for manifest in manifests/*.json plugins/ork*/plugin.json plugins/ork*/.*-plugin/plugin.json; do
  [[ -f "$manifest" ]] || continue
  manifests=$((manifests + 1))
  if ! has="$(jq -r 'has("hooks")' "$manifest")"; then
    refuse "$manifest is not readable JSON"
  elif [[ "$has" != false ]]; then
    refuse "$manifest declares hooks"
  fi
done
for dir in ork ork-codex ork-agy; do
  if [[ -e "plugins/$dir/hooks" ]]; then refuse "plugins/$dir has a hooks folder"; fi
done

components=0
for file in src/skills/*/SKILL.md src/agents/*.md; do
  [[ -f "$file" ]] || continue
  components=$((components + 1))
  if awk 'NR == 1 { if ($0 != "---") exit; next } $0 == "---" { exit } /^hooks:/ { hit = 1; exit } END { exit !hit }' "$file"; then
    refuse "$file registers hooks in its frontmatter"
  fi
done

# Reading nothing is not a pass.
if [[ "$manifests" -eq 0 || "$components" -eq 0 ]]; then
  refuse "read $manifests manifests and $components skills and agents; this check graded nothing"
fi

if [[ "$found" -gt 0 ]]; then
  echo "OrchestKit ships no hooks since 13.0.0. $found problem(s)."
  exit 1
fi
echo "PASS: no hooks in $manifests manifests and $components skills and agents"
