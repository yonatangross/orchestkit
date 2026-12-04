---
name: scratch-dead-key
description: Fixture agent re-adding the dead mcpServers key.
model: sonnet
tools:
  - Read
  - mcp__context7__query-docs
mcpServers: [context7]
---

# Scratch Dead Key

Fail-first: Claude Code ignores mcpServers for plugin agents.
