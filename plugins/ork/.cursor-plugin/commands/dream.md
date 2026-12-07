---
description: "Formerly dream, now memory dream. Use when /ork:dream is typed to tidy and prune memory entries. Removed 2027-01-31."
argument-hint: "[--dry-run]"
disable-model-invocation: true
user-invocable: true
name: dream
allowed-tools: [Bash, Read, Write, Edit, Glob, Grep]
---

## Before running a script from this command (Cursor)

Cursor does not tell a command where this plugin is installed. Run plugin scripts only from the installed plugin directory, never by a relative `skills/...` or `hooks/...` path.

Find the installed plugin directory first:

```bash
(
  ork_ws="$(pwd -P)"
  ork_home="$(cd "$HOME" 2>/dev/null && pwd -P)"
  ork_base="$(cd "$HOME/.cursor/plugins" 2>/dev/null && pwd -P)"
  ork_above=""
  case "$ork_home/" in ("$ork_ws"/*) ork_above=1 ;; esac
  ork_pick() {
    ork_best=""
    ork_best_pj=""
    while IFS= read -r ork_pj; do
      ork_r="$(cd "${ork_pj%/.cursor-plugin/plugin.json}" && pwd -P)" || continue
      case "$ork_r/" in ("$ork_base"/*) ;; (*) continue ;; esac
      if [ -z "$ork_above" ]; then
        case "$ork_r/" in ("$ork_ws"/*) continue ;; esac
      fi
      case "$ork_ws/" in ("$ork_r"/*) continue ;; esac
      grep -Eq '^  "name"[[:space:]]*:[[:space:]]*"ork"' "$ork_pj" || continue
      [ -d "$ork_r/skills/dream" ] || continue
      if [ -z "$ork_best" ] || [ "$ork_pj" -nt "$ork_best_pj" ]; then
        ork_best="$ork_r"
        ork_best_pj="$ork_pj"
      fi
    done
    [ -n "$ork_best" ] && printf '%s\n' "$ork_best"
  }
  ork_real=""
  if [ -n "$ork_base" ]; then
    ork_real="$(find "$ork_base" -maxdepth 6 -type f -path '*/.cursor-plugin/plugin.json' 2>/dev/null | ork_pick)"
  fi
  [ -n "$ork_real" ] || { echo "REFUSED: no installed OrchestKit plugin with this skill under ~/.cursor/plugins"; exit 3; }
  echo "ORK_PLUGIN_DIR=$ork_real"
)
```

Run a script only when this prints `ORK_PLUGIN_DIR=<dir>`, and use that `<dir>` in place of `<ORK_PLUGIN_DIR>` below. If it prints `REFUSED: ...`, stop and tell the user the reason.

# Auto-generated from skills/dream/SKILL.md
# Source: https://github.com/yonatangross/orchestkit


# Dream (alias)

`dream` is now the **dream verb of `memory`**. This file only keeps the typed command `/ork:dream` working. It holds no logic of its own, and the model never loads it on its own.

## When to Use

Only when someone types `/ork:dream`. Do these two things and nothing else:

1. Say in one line: "dream is now `memory dream`. Running that."
2. Read the dream procedure and follow it with the same arguments (the `memory` skill is hidden from the model, so it cannot be called through the Skill tool):

```python
Read("<ORK_PLUGIN_DIR>/skills/memory/references/verb-dream.md")
```

## What changed

- **Where the instructions live.** The full dream procedure moved, text intact, to `memory/references/verb-dream.md`, with its housekeeping, index-budget and safe-delete references and the `index-budget.mjs` script beside it.
- **Output.** Unchanged: consolidated memory files and a rebuilt `MEMORY.md`. The `--dry-run` flag works as before.

## Removal

This alias goes away after 2027-01-31. Update scripts, notes and muscle memory to `/ork:memory dream`.

## Related Skills

- `memory`: the merged skill (remember, search and dream verbs)
- `remember`: the other alias, for the remember verb
