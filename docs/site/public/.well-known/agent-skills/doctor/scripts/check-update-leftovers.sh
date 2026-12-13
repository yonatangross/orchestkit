#!/usr/bin/env bash
# Leftovers after an ork update, for /ork:doctor (#5683). Read only: it lists,
# it never deletes.
#
#   DEAD-ENV KEY        an ORK_* key in the settings "env" block that nothing in
#                       the current plugin version mentions (grep of the current
#                       version folder), so setting it does nothing
#   OLD-VERSION V SIZE  a cached ork version folder other than the current one,
#                       with its size; HELD when a running process names it
#   STALE-RULE PATH     ~/.claude/rules/antipatterns.md. Older ork versions wrote
#                       it; since #5646 none does, and it still loads every session
#
# Usage:
#   check-update-leftovers.sh [--settings FILE] [--cache-dir DIR]
#       [--current-version V] [--rules-dir DIR]
# Defaults: ~/.claude/settings.json, ~/.claude/plugins/cache/orchestkit/ork,
#   the version in CLAUDE_PLUGIN_ROOT, ~/.claude/rules.
#
# Exit 0 nothing found. Exit 1 findings printed. Exit 2 could not observe
# (a settings file that is not JSON is never reported as clean).

set -euo pipefail

SETTINGS="${HOME}/.claude/settings.json"
CACHE_DIR="${HOME}/.claude/plugins/cache/orchestkit/ork"
RULES_DIR="${HOME}/.claude/rules"
CURRENT=""
if [[ -n "${CLAUDE_PLUGIN_ROOT:-}" ]]; then CURRENT="$(basename "$CLAUDE_PLUGIN_ROOT")"; fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --settings) SETTINGS="$2"; shift 2 ;;
    --cache-dir) CACHE_DIR="$2"; shift 2 ;;
    --current-version) CURRENT="$2"; shift 2 ;;
    --rules-dir) RULES_DIR="$2"; shift 2 ;;
    *) echo "usage: check-update-leftovers.sh [--settings F] [--cache-dir D] [--current-version V] [--rules-dir D]" >&2; exit 2 ;;
  esac
done

FOUND=0

# Command lines of running processes, read once (held-version check below).
PS_OUT="$(ps -axo command)"

# 1. dead ORK_ env keys. node exits 3 on a settings file it cannot parse.
READ_KEYS='let s;try{s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))}catch(e){process.exit(3)}
for(const k of Object.keys((s&&s.env)||{}))if(k.startsWith("ORK_"))console.log(k)'
if [[ -f "$SETTINGS" ]]; then
  if ! KEYS="$(node -e "$READ_KEYS" "$SETTINGS")"; then
    echo "UNOBSERVABLE settings file is not valid JSON: $SETTINGS"
    exit 2
  fi
  if [[ -n "$KEYS" ]]; then
    if [[ -z "$CURRENT" || ! -d "$CACHE_DIR/$CURRENT" ]]; then
      echo "UNOBSERVABLE cannot find the current ork folder, so ORK_ keys were not checked"
      exit 2
    fi
    OLDIFS="$IFS"
    IFS=$'\n'
    for key in $KEYS; do
      if ! grep -rqF -- "$key" "$CACHE_DIR/$CURRENT"; then
        echo "DEAD-ENV $key (in $SETTINGS, not read by ork $CURRENT)"
        FOUND=1
      fi
    done
    IFS="$OLDIFS"
  fi
fi

# 2. old cached versions
if [[ -d "$CACHE_DIR" && -n "$CURRENT" ]]; then
  for dir in "$CACHE_DIR"/*/; do
    [[ -d "$dir" ]] || continue
    ver="$(basename "$dir")"
    [[ "$ver" == "$CURRENT" ]] && continue
    size="$(du -sk "$dir" | awk '{print $1}')"
    held=""
    case "$PS_OUT" in *"$CACHE_DIR/$ver/"*) held=" HELD by a running process" ;; esac
    echo "OLD-VERSION $ver ${size}KB$held"
    FOUND=1
  done
fi

# 3. stale rule file
if [[ -f "$RULES_DIR/antipatterns.md" ]]; then
  echo "STALE-RULE $RULES_DIR/antipatterns.md (older ork versions wrote it, none does now; it still loads every session)"
  FOUND=1
fi

if [[ "$FOUND" -eq 0 ]]; then
  echo "OK update-leftovers: nothing left behind"
  exit 0
fi
echo "NOTE: nothing was removed. A version not marked HELD may still be in use by a session this check cannot see; close other sessions before deleting."
exit 1
