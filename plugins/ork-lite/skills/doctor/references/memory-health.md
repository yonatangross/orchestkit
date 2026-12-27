# Memory Health

## Overview

OrchestKit memory is Claude Code's native auto memory: one markdown file per memory plus one
line per file in that directory's `MEMORY.md` index. No MCP server is involved. Doctor checks
the directory, the index budget, and that the index and the files agree.

## Native Memory Status

The memory skill's script reports the directory it resolved, the file count by type, the
index size, and any drift between the index and the files:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" status
```

| Field | Healthy | Problem |
|-------|---------|---------|
| `exists` | `true` | `false`: no memory written yet (not an error) |
| `overBudget` | `false` | `true`: index past the load budget, see below |
| `filesNotIndexed` | `[]` | a file CC never sees, because only the index is loaded |
| `indexedButMissing` | `[]` | an index line that points at a deleted file |

Report `healthy` when every row is in its healthy column, `degraded` otherwise, and
`unavailable` only when the script itself fails to run.

## Auto-Memory Index Budget

The harness injects a per-project
**auto-memory index** (`MEMORY.md`) into context every session. CC loads only
the **first 200 lines OR first 25 KB, whichever comes first** — anything past
either limit is silently dropped (per code.claude.com/docs/memory). CC gives no
warning as you approach those caps; this check makes it actionable by pointing
at the fix (`/ork:memory dream`). A growing index also busts the prompt cache, since it
changes whenever a memory is written.

The index lives under `~/.claude/projects/<encoded-cwd>/memory/MEMORY.md` — the
harness encodes the project path by replacing both `/` and `.` with `-`.

```bash
# Auto-memory index budget check (CC caps at 200 lines OR 25 KB, whichever first).
# ORK_MEM_INDEX override is for the unit test; default derives the per-project index.
MEM_INDEX="${ORK_MEM_INDEX:-$HOME/.claude/projects/$(echo "$PWD" | sed 's|[/.]|-|g')/memory/MEMORY.md}"
BUDGET_BYTES=24986   # 24.4 KB — conservative vs CC's 25 KB load cap
BUDGET_LINES=200     # CC loads the first 200 lines OR 25 KB, whichever comes first

if [ -f "$MEM_INDEX" ]; then
  bytes=$(wc -c < "$MEM_INDEX" | tr -d ' ')
  lines=$(wc -l < "$MEM_INDEX" | tr -d ' ')
  # index lines over ~200 chars are the usual re-bloat cause
  long=$(awk 'length > 200 && /^- \[/' "$MEM_INDEX" | wc -l | tr -d ' ')
  if [ "$bytes" -gt "$BUDGET_BYTES" ]; then
    echo "WARN: MEMORY.md index ${bytes}B > ${BUDGET_BYTES}B budget — run /ork:memory dream to consolidate"
  elif [ "$lines" -gt "$BUDGET_LINES" ]; then
    echo "WARN: MEMORY.md index ${lines} lines > ${BUDGET_LINES} (CC drops the rest) — run /ork:memory dream"
  elif [ "$long" -gt 0 ]; then
    echo "WARN: ${long} index line(s) > 200 chars — run /ork:memory dream (re-bloat risk)"
  else
    echo "OK: MEMORY.md index within budget (${bytes}B, ${lines} lines)"
  fi
fi
```

> `/context` shows what's currently loaded into the window (CC's native view);
> this check is the budget **warning** CC doesn't provide on its own.

### Health Indicators

- Index size ≤ 24.4 KB (conservative vs CC's 25 KB load cap)
- Index ≤ 200 lines total (CC loads the first 200 lines OR 25 KB, whichever first)
- Every index line ≤ ~200 chars (detail belongs in the linked topic file, not the index)
- Fix for all three: `/ork:memory dream` rebuilds the index, capping line length and pruning stale entries

## Troubleshooting

### No memory directory

Nothing to fix. The first `/ork:memory remember` creates the directory, the file and its
index line.

### Index and files disagree

Run `/ork:memory dream`: it rebuilds the index from the files, adds lines for unindexed files
and drops lines whose file is gone.

### A legacy `.claude/memory/` graph store

Older OrchestKit releases kept a JSONL graph store in `.claude/memory/` (`decisions.jsonl`,
`graph-queue.jsonl`). Nothing reads it any more. Copy any decision worth keeping into a
memory file with `/ork:memory remember`, then delete the old files by exact path.
