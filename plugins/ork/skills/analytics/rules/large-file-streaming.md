---
title: Stream large analytics files with jq instead of slurping to prevent OOM crashes
impact: HIGH
impactDescription: "Using jq -s (slurp) on analytics files over 50MB loads the entire file into memory, causing OOM crashes — use streaming jq without -s for large files"
tags: jq, streaming, performance, rotation, large-files
---

## Large File Streaming

Handle large JSONL files (>50MB) with streaming queries and rotation-aware patterns.

**Incorrect — slurping large files into memory:**
```bash
# WRONG: -s loads the entire session log into memory
jq -s 'map(.message.usage // empty | .output_tokens) | add' "$SESSION_FILE"
```

**Correct — streaming without slurp:**
```bash
# RIGHT: process line by line, then aggregate
jq -r '.message.usage // empty | .output_tokens' "$SESSION_FILE" | awk '{ n += $1 } END { print n+0 }'

# RIGHT: for complex aggregations, use reduce
jq -n 'reduce (inputs | .message.usage // empty) as $u (0; . + $u.output_tokens)' "$SESSION_FILE"
```

**Key rules:**
- Check file size before querying: `ls -lh` the target file
- Files >50MB: use streaming `jq` without `-s` (slurp) flag
- Files <50MB: `-s` is fine for `group_by` operations
- For date-range queries, filter by the `timestamp` field before aggregating
