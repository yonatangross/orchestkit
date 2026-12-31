# Analytics jq Queries

## models: token totals per model

Claude Code writes `~/.claude/stats-cache.json`. It has totals per model, not per agent or per spawn.

```bash
jq '.modelUsage | to_entries | map({
  model: .key,
  input: .value.inputTokens,
  output: .value.outputTokens,
  cacheRead: .value.cacheReadInputTokens,
  costUSD: .value.costUSD
}) | sort_by(-.costUSD)' ~/.claude/stats-cache.json
```

## Presentation Format

Present results as clean markdown tables with counts and percentages. If a file does not exist, say that the data is unavailable. Never render an empty or single-bucket result as if it were a breakdown.
