---
name: scratch-dead-key
description: Fixture agent that still carries the ignored mcpServers key.
model: sonnet
tools:
  - Read
  - mcp__context7__resolve-library-id
  - mcp__context7__query-docs
mcpServers: [context7]
---

# Scratch Dead Key

Fail-first for the no-mcpServers check.
