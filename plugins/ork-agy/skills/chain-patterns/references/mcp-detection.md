# MCP Detection via ToolSearch

Probe MCP server availability before using any MCP tool. This prevents hard crashes when a user doesn't have a specific MCP server configured.

## Skip the probe when alwaysLoad is set (CC 2.1.121+)

`@2.1.121` introduced `"alwaysLoad": true` in `.mcp.json`: flagged servers stay in the tool registry from session start, so the probe is redundant. A project-level `.mcp.json` can set `alwaysLoad: true` on `context7` and `sequential-thinking` (the T2 pair). On those servers, **skip the probe and call the MCP tool directly** — the fallback for downgraded users is already encoded in the schema (CC < 2.1.121 silently ignores unknown keys, so the server still loads but on-demand; the existing probe path remains valid).

```python
# CC 2.1.121+ with alwaysLoad: skip probe entirely
mcp__context7__query-docs(libraryId="...", query="...")  # only if a context7 server is configured
```

If a downstream skill is unsure whether the user adopted `alwaysLoad`, it MAY still probe; the cost is one ToolSearch call and the result is the same. The recommendation: project skills assume `alwaysLoad` for the T2 pair; user-facing one-off scripts probe defensively.

## Probe Pattern (CC < 2.1.121, or non-alwaysLoad servers)

```python
# Run ALL probes in ONE message (parallel, ~50ms each):
ToolSearch(query="select:mcp__context7__resolve-library-id")
ToolSearch(query="select:mcp__sequential-thinking__sequentialthinking")

# Write capability map (read by all subsequent phases):
Write(".claude/chain/capabilities.json", JSON.stringify({
  "context7": true,      // or false if ToolSearch returned no results
  "sequential": false,   // not installed
  "timestamp": "2026-03-07T16:30:00Z"
}))
```

## Usage in Skill Phases

```python
# Read capabilities (already written at skill start):
caps = Read(".claude/chain/capabilities.json")

# BEFORE any MCP call, check capability:
if caps.context7:
    mcp__context7__query-docs(libraryId="...", query="...")
else:
    # T1 fallback: WebFetch docs directly
    WebFetch("https://docs.example.com/api")

if caps.sequential:
    mcp__sequential-thinking__sequentialthinking(thought="...", ...)
else:
    # T1 fallback: use inline evaluation rubric
    # (the skill's own SKILL.md scoring instructions)
```

## 3-Tier Model

| Tier | Servers | Who Has It |
|------|---------|-----------|
| T1: Core | None (CC built-in tools only) | Every CC user |
| T2: Enhanced | context7, sequential-thinking | Most CC users (free npm MCPs) |
| T3: Power | tavily, agent-browser | Power users (API keys required) |

**Rule:** T1 MUST always work. T2/T3 enhance but never required.

## Important Notes

- ToolSearch is fast (~50ms) — probe overhead is negligible
- Probe ONCE at skill start, not before every MCP call
- Store in `.claude/chain/capabilities.json` so all phases can read it
- If a probe fails (tool not found), treat as `false` — never error
