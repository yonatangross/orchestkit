---
name: dream
license: MIT
compatibility: "Claude Code 2.1.332+. Requires: memory skill."
description: "Formerly dream, now memory dream. Use when /ork:dream is typed to tidy and prune memory entries. Removed 2027-01-31."
argument-hint: "[--dry-run]"
user-invocable: true
disable-model-invocation: true
metadata:
  category: mcp-enhancement
  version: "2.0.0"
  author: "OrchestKit"
  complexity: "low"
  tags: "memory, dream, alias, deprecated"
---

# Dream (alias)

`dream` is now the **dream verb of `memory`**. This file only keeps the typed command `/ork:dream` working. It holds no logic of its own, and the model never loads it on its own.

## When to Use

Only when someone types `/ork:dream`. Do these two things and nothing else:

1. Say in one line: "dream is now `memory dream`. Running that."
2. Read the dream procedure and follow it with the same arguments (the `memory` skill is hidden from the model, so it cannot be called through the Skill tool):

```python
Read("${CLAUDE_SKILL_DIR}/../memory/references/verb-dream.md")
```

## What changed

- **Where the instructions live.** The full dream procedure moved, text intact, to `memory/references/verb-dream.md`, with its housekeeping, index-budget and safe-delete references and the `index-budget.mjs` script beside it.
- **Output.** Unchanged: consolidated memory files and a rebuilt `MEMORY.md`. The `--dry-run` flag works as before.

## Removal

This alias goes away after 2027-01-31. Update scripts, notes and muscle memory to `/ork:memory dream`.

## Related Skills

- `memory`: the merged skill (remember, search and dream verbs)
- `remember`: the other alias, for the remember verb
