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
# it). plugins/ork-agy/plugin.json is NOT a release-please extra-file: the
# File Guard would read a newly added file as a hand-set version, and the
# release rebuild restamps it from plugins/ork anyway. release-please.yml
# ALLOWED still lists the file so a release PR may carry the restamp.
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

if [[ ! -f "$SOURCE_PLUGIN/plugin.json" || ! -d "$SOURCE_PLUGIN/agents" ]]; then
  echo "agy export needs a built ork plugin with plugin.json and agents/: $SOURCE_PLUGIN" >&2
  exit 1
fi

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR/agents"

cp "$SOURCE_PLUGIN/plugin.json" "$OUTPUT_DIR/plugin.json"
cp -R "$SOURCE_PLUGIN/skills" "$OUTPUT_DIR/skills"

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
