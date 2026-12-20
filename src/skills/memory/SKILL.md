---
name: memory
disable-model-invocation: true
license: MIT
compatibility: "Claude Code 2.1.350+. Every verb uses native memory files and needs no MCP server."
description: "Memory in five verbs: remember (store a decision or pattern), search (search, load, history, status), dream (consolidate stale memory files), handoff (add a note to the automatic session handoff) and resume (check that handoff against live state). Use when storing, finding, cleaning up or resuming."
argument-hint: "[remember|search|dream|handoff|resume] [text, query or flags]"
context: inherit
user-invocable: true
allowed-tools: "Read Write Edit Grep Glob Bash AskUserQuestion"
effort: low
model: sonnet
metadata:
  category: workflow-automation
  version: "3.0.0"
  author: "OrchestKit"
  complexity: "medium"
  tags: "memory, best-practices, session, context, search, remember, dream"
triggers:
  keywords: [memory, recall, remember, dream, "search memory", "past decisions", "load context", "prior decisions", "what did we decide", save, store, record, "best practice", "anti-pattern", "lets not forget", "mark this", consolidate, "clean memory", "prune memory", "memory cleanup", "stale memories", "merge memories", "memory maintenance", "tidy memory", "stale memory entries", "memory files", "prune memories"]
  examples:
    - "search my memory for past database decisions"
    - "what did we decide about pagination last time"
    - "remember that we chose Postgres over MongoDB"
    - "save this decision: always use cursor-based pagination"
    - "consolidate my memory files"
    - "clean up stale memory entries"
  anti-triggers: [commit, implement, explore]
paths:
  - ".claude/memory/**"
  - ".claude/projects/**/memory/**"
---

# Memory - Remember, Search, Dream, Handoff, Resume

Five verbs: `remember` (store, "Verb: remember" below), `search` (read, the subcommands below), `dream` (consolidate, `Read("references/verb-dream.md")`), `handoff` and `resume` (the session handoff, `Read("references/verb-handoff.md")`). Formerly a separate dream skill; it is now `/ork:memory dream`.

> **Cross-session read strategy (Opus 5.5 / CC 2.1.111+):** Opus 5.5 reads filesystem memory reliably across sessions. When loading context at session start, prefer the layered read order:
> 1. `~/.claude/projects/<slug>/memory/MEMORY.md` (durable index — load first, always)
> 2. `.claude/chain/state.json` + most recent `NN-*.json` handoff (session continuation)
>
> Layer 1 is cheap (small index file), Layer 2 is scoped (session-specific). Do not dump every memory file into context: use the index to narrow the search first.

## Argument Resolution

```python
SUBCOMMAND = "$ARGUMENTS[0]"  # First token: remember, dream, handoff, resume, or search, load, history, status
QUERY = "$ARGUMENTS[1]"       # Second token onward: search query, text to remember, or flags
# $ARGUMENTS is the full string (CC 2.1.59 indexed access)
```

`remember`: follow "Verb: remember" below. `dream`: `Read("references/verb-dream.md")` (flag `--dry-run`). `handoff` and `resume`: `Read("references/verb-handoff.md")`. Anything else is a search subcommand.

## Usage

```bash
memory remember <text> # Store a decision or pattern (flags below)
memory dream            # Consolidate memory files (--dry-run)
memory handoff <note>   # Add a human note to the automatic session handoff
memory resume           # Read the handoff and re-check each claim: LIVE, STALE or GONE
memory search <query>  # Search memory files
memory load             # Load the MEMORY.md index at session start
memory history          # Memory files by date
memory status           # Memory directory and index health
```

---

## When No Subcommand Is Given

With no verb, ask which one (`remember`, `search`, `dream`). For `search`, ask which subcommand:

```python
AskUserQuestion(
  questions=[{
    "question": "What memory operation do you need?",
    "header": "Operation",
    "options": [
      {"label": "search", "description": "Search decisions and patterns in memory files"},
      {"label": "load", "description": "Load relevant context for this session"},
      {"label": "history", "description": "Memory files by date (--since 7d)"},
      {"label": "status", "description": "Check memory system health"}
    ],
    "multiSelect": false
  }]
)
```

---

## Subcommands

Load details: `Read("references/memory-commands.md")` for full usage, flags, output formats, and context-aware result limits for each subcommand.

| Subcommand | Purpose |
|------------|---------|
| `search` | Search memory files by keyword (name and description rank above body). Supports `--category`, `--limit`, `--agent`, `--global`. |
| `load` | Show the `MEMORY.md` index and the file count. Supports `--global` |
| `history` | Memory files by modified date. Supports `--since 7d`, `--category`, `--limit` |
| `status` | Directory, file counts by type, index size against the 200 line and 25KB limits, files missing from the index, index lines with no file |

---

## Text to paste or send

Follow `Read("../../shared/rules/copy-at-the-spot.md")` for addressed chat blocks and per-row copy buttons.

## Workflow

### 1. Parse Subcommand
```
Extract first argument as subcommand
If no subcommand -> AskUserQuestion
Validate subcommand is one of: remember, dream, handoff, resume, search, load, history, status
Parse remaining flags
Check for --agent <agent-id> flag → agent_id: "ork:{agent-id}"
```

### 2. Execute Subcommand
Route to appropriate handler based on subcommand.

### 3. Report Results
Format output appropriate to the operation.

---

## Rules Quick Reference

| Rule | Impact | What It Covers |
|------|--------|----------------|
| deduplication-strategy (load `rules/deduplication-strategy.md`) | HIGH | Edit-over-Write pattern, anchor-based insertion, verification |

---

## Session Resume

Load details: `Read("references/session-resume-patterns.md")` for CC 2.1.31 resume hints, context capture before ending, and resume workflows for PRs, issues, and implementations.

---

## Verb: remember (store decisions and patterns)

One memory is one markdown file in the Claude Code auto memory directory plus one line in that directory's `MEMORY.md` index. No MCP server is needed. The script `scripts/native-memory.mjs` does the writing, so the file format, the index line and the safety rules are the same every time.

> **Where it writes (VERIFIED, code.claude.com/docs/en/memory).** `autoMemoryDirectory` from settings if set, else `~/.claude/projects/<project>/memory/`. The project is derived from the git repository, so every worktree of one repo shares the directory. Writes there skip the edit prompt. `--global` writes `~/.claude/memory/` instead (a normal edit prompt applies).
>
> **When a new memory shows up.** Claude Code loads `MEMORY.md` at session start (first 200 lines or 25KB) and reads topic files on demand. A file written now is not in this session's prompt until the conversation is cleared or compacted; `memory search` reads it immediately.
>
> **Short-lived handoff state** (current phase, pending approvals) is not a memory: it goes in `.claude/chain/*.json`.

### Argument Resolution

```python
TEXT = "$ARGUMENTS"        # Full argument string; drop the leading `remember` token, e.g., "We use cursor pagination"
FLAG = "$ARGUMENTS[1]"     # Token after `remember` — check for --success, --failed, --category, --agent, --global
# $ARGUMENTS[0] is the verb; flags start at $ARGUMENTS[1] (CC 2.1.59 indexed access)
# Remaining tokens after flags = the text to remember
```

### Usage

```
remember <text>
remember --category <category> <text>
remember --success <text>     # a pattern that worked
remember --failed <text>      # an anti-pattern (stored as feedback)
remember --agent <agent-id> <text>
remember --global <text>      # cross-project, ~/.claude/memory/
```

| Flag | Behavior |
|------|----------|
| (default) | Write a `project` memory file and its index line |
| `--success` / `--failed` | Record the outcome; `--failed` is stored as type `feedback` |
| `--category <cat>` | Kept in the file's `metadata.category` (`preference` maps to type `user`, `reference` to `reference`) |
| `--agent <agent-id>` | Kept in `metadata.agent`; `search --agent` filters on it |
| `--global` | Write to `~/.claude/memory/` |
| `--type <t>` | Set the type directly: `user`, `feedback`, `project`, `reference` |
| `--force` | Write a new file even when a near duplicate exists |

Types are the four Claude Code uses in frontmatter: `user`, `feedback`, `project`, `reference`. Categories (decision, architecture, pattern, blocker, constraint, preference, pagination, database, authentication, api, frontend, performance) stay as a tag. `Read("references/category-detection.md")` has the keyword map.

### Workflow

1. **Parse input.** Flags above; if both `--success` and `--failed`, ask which. Empty text: ask for it. More than 2000 characters: truncate with a notice.
2. **Auto-Detect the category and pick name, one-line description and body.** Category comes from the flag, else from keywords (`references/category-detection.md`: chose or decided is `decision`, pattern or convention is `pattern`, blocked or workaround is `blocker`, and so on). The name is a short noun phrase. The description is one line a future session can act on: it is the index text, so keep it under 150 characters. Detail goes in the body. For an anti-pattern, find the lesson ("should have", "instead use"); if there is none, ask what to do instead.
3. **Confirm type and scope** with `AskUserQuestion` unless the invocation already gave them (`--type`, `--global`): type (Preference, Project fact, Reference, Feedback) and scope (this project, all projects, this session only). "This session only" prints and writes nothing. Pre-select the auto-detected type when confident.
4. **Write.** `node ${CLAUDE_SKILL_DIR}/scripts/native-memory.mjs remember --name <n> --description <d> --body <text> [--type t] [--category c] [--success|--failed] [--agent a] [--global]`. Exit 0 wrote it (`created` or `updated`), exit 1 refused, exit 2 bad input.
   - **Duplicate (exit 1, `duplicate`).** The script found a file with about the same name and description. Show it and update that one (rerun with the same name as the existing file), or pass `--force`. This replaces the old "search the graph before creating".
   - **Not ours (exit 1, `not-ours`).** A file with that name exists and was not written by this script (it has no `writer: ork-memory` marker). It is never overwritten. Pick another name or edit it by hand.
5. **Confirm.** Show the file path, the type and the index line. `Read("references/confirmation-templates.md")` has the output templates.
6. **Index too long.** If `memory status` says `overBudget`, the index is past 200 lines or 25KB and the tail is dropped on load. Run `/ork:memory dream`, which demotes old entries (`references/index-budget.md`).

If a settings file in the repository sets `autoMemoryDirectory` and `permissions.blockReadsOutsideWorkingDirectories` is on, Claude Code loads and saves no auto memory there, so a write lands where nothing is read. `memory status` prints the directory; check it is the one Claude Code names in the session.

### File-Based Memory Updates by hand

When editing `MEMORY.md` or a memory file yourself: prefer Edit over Write to keep existing content, anchor on stable lines (`## Recent Decisions`, `## Patterns`), see `rules/deduplication-strategy.md`.

## The retired graph

The MCP memory graph (`mcp__memory__*`) is no longer part of OrchestKit, and OrchestKit does not bundle a memory MCP server. No verb reads or writes it, and no skill or agent lists its tools. Memory files are the store. Data you already hold in a graph you configured yourself stays there; OrchestKit does not read, migrate or delete it. To keep typed relations, link memory files to each other with `[[name]]` in the body.

---

## References

Load on demand with `Read("references/<file>")`:

| File | Content |
|------|---------|
| `verb-handoff.md` | Handoff and resume: what the hooks write, the LIVE/STALE/GONE re-check, what else already covers continuity |
| `verb-dream.md`, `housekeeping.md`, `index-budget.md`, `safe-deletes.md` | Dream: the full verb, housekeeping, MEMORY.md budget, safe deletes |
| `category-detection.md`, `confirmation-templates.md`, `examples.md` | Remember: categories, confirmation and examples |
| `memory-commands.md`, `session-resume-patterns.md` | Search: subcommands, resume |

---

## Error Handling

- If subcommand invalid: Show usage help
- If memory files corrupt: Report and offer repair
- If search query empty: Show recent files instead
- If no search results: Suggest alternatives
- Remember: empty text -> ask user for content; text >2000 chars -> truncate with notice
- Remember: both --success and --failed -> ask user to clarify
- Remember: script exits 1 -> read its `error` and `refused`, never retry with a different path to get around it
- Search: memory directory missing -> say so and show the path it looked in
