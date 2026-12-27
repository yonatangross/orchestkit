#!/usr/bin/env bash
# Assemble plugins/ork-agy, the Antigravity (agy) export of the ork plugin.
#
# Why a separate tree: agy 1.5.25 accepts an agent `model:` only as one of its
# own tiers (inherit, flash_lite, flash, pro) or the key absent, and skips any
# other value ("Invalid model tier <x>. The loader skips this agent"). ork's
# agents carry Claude Code aliases (sonnet, opus, haiku), which Claude Code
# needs, so src/agents stays as it is and this export maps the tier per host.
# agy ignores an `agents` path field in the root plugin.json (probed with a
# string and an array, 2026-12-05: still read agents/), so the mapped agents
# cannot live beside the Claude Code ones in plugins/ork.
#
# Shape: plugin.json (Agent Plugins schema, name "ork" so commands keep the
# ork:<name> spelling), agents/ with mapped tiers, and skills as a real copy of
# plugins/ork/skills (the CI build check forbids symlinks under plugins/).
# `version` is copied from plugins/ork at build time (the schema test requires
# it). plugins/ork-agy/plugin.json is also a release-please extra-file, so a
# release PR stamps it with plugins/ork and the build drift check stays green
# (tests/ci/test-versioned-manifests-stamped.mjs, #4038). The File Guard reads
# a newly added governed file as a hand-set version, so the PR that adds it
# carries the release-please-override label. release-please.yml ALLOWED lists
# the file so a release PR may carry the stamp.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SOURCE_PLUGIN="${AGY_SOURCE_PLUGIN:-$PROJECT_ROOT/plugins/ork}"
OUTPUT_DIR="${AGY_OUTPUT_DIR:-$PROJECT_ROOT/plugins/ork-agy}"

# The one tier map. Claude Code alias on the left, agy tier on the right.
# inherit is valid on both hosts and passes through unchanged.
AGY_TIER_MAP=(
  "sonnet=flash"
  "opus=pro"
  "haiku=flash_lite"
  "inherit=inherit"
)

map_tier() {
  local from="$1" pair
  for pair in "${AGY_TIER_MAP[@]}"; do
    if [[ "${pair%%=*}" == "$from" ]]; then
      printf '%s' "${pair#*=}"
      return 0
    fi
  done
  return 1
}

if [[ "${1:-}" == "--print-map" ]]; then
  printf '%s\n' "${AGY_TIER_MAP[@]}"
  exit 0
fi

if [[ ! -f "$SOURCE_PLUGIN/plugin.json" || ! -d "$SOURCE_PLUGIN/agents" || ! -d "$SOURCE_PLUGIN/skills" ]]; then
  echo "agy export needs a built ork plugin with plugin.json, agents/ and skills/: $SOURCE_PLUGIN" >&2
  exit 1
fi

# The build deletes OUTPUT_DIR before it writes, so refuse any directory that
# is not a previous agy export: an empty path, the checkout, HOME, or a
# directory with other content and no plugin.json named ork.
if [[ -z "$OUTPUT_DIR" || "$OUTPUT_DIR" == "/" || "$OUTPUT_DIR" == "$PROJECT_ROOT" || "$OUTPUT_DIR" == "$HOME" ]]; then
  echo "agy export: refusing to delete '$OUTPUT_DIR'" >&2
  exit 1
fi
if [[ -e "$OUTPUT_DIR" ]]; then
  if [[ -z "$(ls -A "$OUTPUT_DIR")" ]]; then
    :
  elif [[ -f "$OUTPUT_DIR/plugin.json" && "$(jq -r '.name // empty' "$OUTPUT_DIR/plugin.json")" == "ork" && -d "$OUTPUT_DIR/agents" ]]; then
    :
  else
    echo "agy export: '$OUTPUT_DIR' is not an earlier agy export, refusing to delete it" >&2
    exit 1
  fi
fi

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR/agents"

cp "$SOURCE_PLUGIN/plugin.json" "$OUTPUT_DIR/plugin.json"
cp "$PROJECT_ROOT/LICENSE" "$PROJECT_ROOT/src/SECURITY.md" "$OUTPUT_DIR/"
cp -R "$SOURCE_PLUGIN/skills" "$OUTPUT_DIR/skills"
# Agent bodies load shared/status-protocol.md through CLAUDE_PLUGIN_ROOT.
if [[ -d "$SOURCE_PLUGIN/shared" ]]; then
  cp -R "$SOURCE_PLUGIN/shared" "$OUTPUT_DIR/shared"
fi

count=0
for agent in "$SOURCE_PLUGIN"/agents/*.md; do
  name="$(basename "$agent")"
  tier="$(awk '/^---$/{n++; if (n==2) exit; next} n==1 && /^model:/{sub(/^model:[ \t]*/, ""); print; exit}' "$agent")"
  if [[ -z "$tier" ]]; then
    cp "$agent" "$OUTPUT_DIR/agents/$name"
  else
    if ! mapped="$(map_tier "$tier")"; then
      echo "agy export: $name has model '$tier' with no agy tier in AGY_TIER_MAP" >&2
      exit 1
    fi
    awk -v mapped="$mapped" '
      /^---$/ { n++ }
      n==1 && !done && /^model:/ { print "model: " mapped; done=1; next }
      { print }
    ' "$agent" > "$OUTPUT_DIR/agents/$name"
  fi
  count=$((count + 1))
done

echo "  agy plugin assembled: ork-agy, $count agents"
