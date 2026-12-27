---
title: Probe Before Use
impact: HIGH
impactDescription: Prevents crashes when MCP servers are not configured
tags: [mcp, resilience, toolsearch]
---

# Probe Before Use

Always run ToolSearch probes before calling any MCP tool.

## Incorrect

```python
# BAD: Assumes the context7 MCP exists, crashes if not installed
mcp__context7__resolve-library-id(libraryName="zod")
```

## Correct

```python
# GOOD: Probe first, use conditionally
ToolSearch(query="select:mcp__context7__resolve-library-id")
# → if found: call it
# → if not found: skip or use Grep fallback

caps = Read(".claude/chain/capabilities.json")
if caps.context7:
    mcp__context7__resolve-library-id(libraryName="zod")
else:
    WebFetch("https://zod.dev")
```

## When to Probe

- Once at skill start (not before every call)
- Store results in `.claude/chain/capabilities.json`
- All subsequent phases read the capability map

## Exception: alwaysLoad (CC 2.1.121+)

If the project's `.mcp.json` sets `"alwaysLoad": true` on a server, **skip the probe**. The server is in the tool registry from session start; the probe is wasted work. A project can set `alwaysLoad: true` for `context7` and `sequential-thinking` (the T2 pair). On older CC, `alwaysLoad` is an unknown key and is silently ignored; the on-demand probe path still works as a fallback if the skill keeps it.

```python
# CC 2.1.121+ with alwaysLoad on the T2 pair: probe-free
mcp__context7__resolve-library-id(libraryName="zod")    # always loaded
```
