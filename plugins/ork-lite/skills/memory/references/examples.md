# Native memory examples

`<dir>` stands for the directory returned by the helper.

## Project decision

**Input:** `/ork:memory remember Cursor-based pagination scales well for large datasets`

**Output:**
```
Created project memory at <dir>/project_cursor-pagination.md
MEMORY.md
- [Cursor pagination](project_cursor-pagination.md) · Use cursors for large datasets
```

Run `/ork:memory search pagination` to retrieve it immediately.

## Anti-Pattern

**Input:** `/ork:memory remember --failed Offset pagination caused timeouts on tables with 1M+ rows. Use cursors instead.`

**Output:**
```
Created feedback memory at <dir>/feedback_offset-pagination.md
MEMORY.md
- [Offset pagination](feedback_offset-pagination.md) · Use cursors to avoid timeouts at 1M rows
Lesson: Use cursors instead.
```

## Agent-Scoped Memory

**Input:** `/ork:memory remember --agent backend-system-architect Use connection pooling with min=5, max=20`

**Output:**
```
Created project memory at <dir>/project_connection-pooling.md
MEMORY.md
- [Connection pooling](project_connection-pooling.md) · Keep 5 to 20 connections in the pool
Agent: backend-system-architect
```
