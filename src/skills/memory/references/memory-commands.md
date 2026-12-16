# Memory Subcommand Reference

Complete usage, flags, and output format details for each `/ork:memory` subcommand.

## `search` - Search Memory Files

Search the memory files by keyword. Native memory files are the store; the graph is an optional extra.

**Usage:**
```bash
/ork:memory search <query>                    # Search memory files
/ork:memory search --category <cat> <query>   # Filter by category tag
/ork:memory search --limit <n> <query>        # Limit results (default: 10)
/ork:memory search --agent <agent-id> <query> # Filter by agent tag
/ork:memory search --global <query>           # Search ~/.claude/memory instead
```

**How it runs:** `node ${CLAUDE_SKILL_DIR}/scripts/native-memory.mjs search <query> [--category c] [--agent a] [--limit n] [--global] [--dir <path>]`. Each query word scores 2 when it is in the file's name or description and 1 when it is only in the body; results sort by score, then newest first. An empty query lists the newest files. For literal matches such as short identifiers, use Grep on Markdown files in the returned `dir`, including `MEMORY.md`. Respect the same filters and limit. For an explicit legacy graph request, follow the optional Graph section in SKILL.md after returning file matches.

**Context-Aware Result Limits:**

| Context Usage | Default Limit | Behavior |
|---------------|---------------|----------|
| 0-70% | 10 results | Full results with details |
| 70-85% | 5 results | Reduced, summarized results |
| >85% | 3 results | Minimal with "more available" hint |

**Result Format:**

```
Found {count} results matching "{query}":

[FILE] {name} ({type}, {category})
   {description}
   {path}
```

No results:
```
No results found matching "{query}"

Try:
- Broader search terms
- /ork:memory remember to store new decisions
- --global flag to search cross-project memory
```

---

## `load` - Load Session Context

Show the memory index so the session starts from what was recorded.

```bash
/ork:memory load              # Show MEMORY.md and the file count
/ork:memory load --global     # The same for ~/.claude/memory
```

Runs `native-memory.mjs load`. Claude Code already loads `MEMORY.md` at session start (first 200 lines or 25KB); `load` is for a mid-session read or for a directory it does not load. Topic files are read on demand with Read.

---

## `history` - Memory Timeline

Memory files by modified date, newest first.

```bash
/ork:memory history                    # Recent memories
/ork:memory history --category <cat>   # Filter by category tag
/ork:memory history --since 7d         # Last 7 days
```

Runs `native-memory.mjs history [--since 7d] [--category c] [--limit n]`. Output is a table: date, type, name, description.

---

## `viz` - Knowledge Graph Visualization

Render the local knowledge graph as a Mermaid diagram. See [mermaid-patterns.md](mermaid-patterns.md) for complete rendering reference.

**Usage:**
```bash
/ork:memory viz                  # Full graph
/ork:memory viz --entity <name>  # Focus on specific entity
/ork:memory viz --depth 2        # Limit relationship depth
/ork:memory viz --type <type>    # Filter by entity type
```

**Entity types:**
- Technology, Agent, Pattern, Decision, Project, AntiPattern, Constraint, Preference

**Relation types:**
- USES, RECOMMENDS, REQUIRES, ENABLES, PREFERS, CHOSE_OVER, USED_FOR, CONFLICTS_WITH

---

## `status` - Memory Health Check

```bash
/ork:memory status
```

Runs `native-memory.mjs status`. Output:

```
Memory Status:
  Directory:      ~/.claude/projects/<project>/memory
  Files:          42 (project 30, feedback 8, user 3, reference 1)
  Written by us:  12
  Index:          61 lines, 7.2 KB (limit 200 lines or 25 KB)
  Not indexed:    user_stray.md
  Dangling index: gone.md
```

`overBudget: true` means the tail of the index is dropped on load; run `/ork:memory dream`.
