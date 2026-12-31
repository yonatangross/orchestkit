---
name: analytics
license: MIT
compatibility: "Claude Code 2.1.350+."
description: "Local usage analytics: model tokens, cost, trends, session replay, skill outcomes. Use when reviewing usage, performance or costs."
argument-hint: "[models|session|cost|trends|summary|outcomes|otel]"
context: inherit
user-invocable: false
allowed-tools: "Bash Read Grep Glob AskUserQuestion"
effort: low
model: haiku
metadata:
  category: document-asset-creation
  version: "2.1.0"
  author: "OrchestKit"
  complexity: "low"
  tags: "analytics, metrics, usage, data-visualization, dashboard, recharts, charts, widgets, session, cost, tokens, model-delegation"
---

# Cross-Project Analytics

Read the local files Claude Code writes, plus the outcome records of this skill. Everything stays on this machine.

OrchestKit collects no usage data. Its telemetry hooks are gone, so there is no per-agent, per-skill, per-team or hook-timing report. Older versions left `*.jsonl` files in `~/.claude/analytics/`; nothing adds to them, so never present them as current usage. For authoritative recent usage and cost, prefer Claude Code's built-in `/usage`, which also breaks cost down by skill, agent, plugin and MCP server.

Answer from the local files rather than guessing: token and cost totals live in `~/.claude/stats-cache.json`, and session logs in `~/.claude/projects/`. Query them with `jq` one-liners (below) and present real counts, not pointers to dashboards.

## Subcommands

Parse the user's argument to determine which report to show. If no argument provided, use AskUserQuestion to let them pick.

| Subcommand | Description | Data Source | Reference |
|------------|-------------|-------------|-----------|
| `models` | Model delegation from **token totals** in `stats-cache.json`. Per-spawn attribution is unavailable | `stats-cache.json` | `references/jq-queries.md` |
| `session` | Replay a session timeline with tools, tokens, timing | CC session JSONL | `references/session-replay.md` |
| `cost` | Token cost estimation with cache savings | `stats-cache.json` | `references/cost-estimation.md` |
| `trends` | Daily activity, model delegation, peak hours | `stats-cache.json` | `references/trends-analysis.md` |
| `summary` | Unified view of models, cost, trends and outcomes | The sources above | `references/jq-queries.md` |
| `outcomes` | Grade one finished run of `commit`, `review-pr`, `create-pr` or `write-prd` on the artifact it left. Prints the grade; stores a local row only when a person turned sharing on. No network | `skill-outcomes.jsonl` | `references/outcomes.md` |
| `otel` | CC 2.1.117 + 2.1.122 + 2.1.126 OTEL enrichments: top slash commands (user vs model), per-effort cost, effort-vs-success correlation, skill activation by trigger type, most-mentioned `@` targets | `~/.claude/otel/*.jsonl`, or user-named Loki + Prometheus endpoints after schema discovery | `references/otel-fields.md`, `references/otel-gateway-source.md` |

### Quick Start Example

```bash
# Cost per model: input + output token counts (multiply by per-model pricing;
# count cache-read tokens separately — prompt-cache hits are ~90% cheaper, so
# cache savings materially lower the real total)
jq '.modelUsage | to_entries | map({model: .key, input: .value.inputTokens, output: .value.outputTokens, cacheRead: .value.cacheReadInputTokens})' ~/.claude/stats-cache.json
```

### Quick Subcommand Guide

**`models`**: run the jq query from `Read("references/jq-queries.md")` and present the result as a markdown table.

**`session`** — Follow the 4-step process in `Read("references/session-replay.md")`: locate session file, resolve reference (latest/partial/full ID), parse JSONL, present timeline.

**`cost`** — Apply model-specific pricing from `Read("references/cost-estimation.md")` to CC's stats-cache.json. Show per-model breakdown, totals, and cache savings. On CC >= 2.1.174, cross-check against CC-native `/usage` per-component attribution (see 'CC-Native /usage Attribution' below).

**`trends`** — Follow the 4-step process in `Read("references/trends-analysis.md")`: daily activity, model delegation, peak hours, all-time stats.

**`summary`**: Run `models`, `cost`, `trends` and, when records exist, `outcomes show`, and present a unified view. If `~/.claude/otel/*.jsonl` exists with non-empty content, append the three OTEL panels from `otel-fields.md`; otherwise omit them (do not render empty panels).

**`otel`** — Render the OTEL panels: 3 from CC 2.1.117 (top slash commands user-vs-model, per-effort cost, effort-vs-success correlation), 3 from CC 2.1.119 (oversized inputs, pre/post latency, see `otel-fields.md`), 1 from CC 2.1.122 (most-mentioned `@` targets), and 1 from CC 2.1.126 (skill activation by trigger type). See `Read("references/otel-fields.md")` for queries, graceful-fallback rules, and panel semantics. Each panel falls back cleanly to "no OTEL data available (upgrade to CC ≥ X)" when its specific file is absent or empty — render only the panels with data.

**`outcomes`**: run `node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs"` as `record --skill <name> ...`, `setting get|set`, `show` or `send` (a dry run that lists what would be sent and sends nothing). It grades the artifact, never the agent's account, and makes no network call. With the setting off (the default) it prints the grade and writes nothing; it stores a row in `~/.claude/analytics/skill-outcomes.jsonl` only after a person at a terminal ran `setting set seats`. Load `Read("references/outcomes.md")` for the arguments, the four graders, the record fields and what withdrawal does. Never run `setting set seats`, never open a terminal to type its answers, and never write or edit `outcomes-setting.json` or `outcomes-consent.jsonl`: only a person turns recording on, at their own terminal.

## Data Files

Load `Read("references/data-locations.md")` for complete data source documentation.

| File | Contents |
|------|----------|
| `~/.claude/stats-cache.json` | Daily activity, tokens and cost per model, written by Claude Code |
| `~/.claude/projects/<project>/*.jsonl` | Session logs, written by Claude Code |
| `~/.claude/analytics/skill-outcomes.jsonl` | One graded record per `outcomes record` run (pass, fail or unknown) |

## Rules

Each category has individual rule files in `rules/` loaded on-demand:

| Category | Rule | Impact | Key Pattern |
|----------|------|--------|-------------|
| Data Integrity | `rules/data-privacy.md` | CRITICAL | Hash project IDs, never log PII, local-only |
| Cost & Tokens | `rules/cost-calculation.md` | HIGH | Separate pricing per token type, cache savings |
| Performance | `rules/large-file-streaming.md` | HIGH | Streaming jq for >50MB, rotation-aware queries |
| Visualization | `rules/visualization-recharts.md` | HIGH | Recharts charts, ResponsiveContainer, tooltips |
| Visualization | `rules/visualization-dashboards.md` | HIGH | Dashboard grids, stat cards, widget registry |

**Total: 5 rules across 4 categories**

## References

| Reference | Contents |
|-----------|----------|
| `references/jq-queries.md` | Ready-to-run jq query for model token totals |
| `references/session-replay.md` | Session JSONL parsing, timeline extraction, presentation |
| `references/cost-estimation.md` | Pricing table, cost formula, daily cost queries |
| `references/trends-analysis.md` | Daily activity, model delegation, peak hours queries |
| `references/data-locations.md` | All data sources, file formats, CC session structure |
| `references/outcomes.md` | The `outcomes` subcommand: arguments, graders, record fields, setting and consent |
| `references/otel-fields.md` | CC 2.1.117 OTEL fields (command_name, command_source, effort), queries, and dashboard panels |

## Important Notes

- Session logs and outcome records are JSONL (newline-delimited JSON)
- For large files (>50MB), use streaming `jq` without `-s` — load `Read("rules/large-file-streaming.md")`

## CC-Native /usage Attribution (2.1.174+)

CC 2.1.174 added per-component attribution to `/usage`: cache misses, long-context usage, subagent costs, and per-skill / per-agent / per-plugin / per-MCP cost breakdowns over the last 24h / 7d. It currently surfaces in the VSCode "Account & usage" dialog; in the terminal, run `/usage`.

When the user asks "which skill/agent actually costs the most" or questions ork's local estimates, direct them to `/usage` as the authoritative source — CC's own attribution supersedes ork's heuristic `cost` estimates for the windows it covers. Use ork's `cost`/`otel` views for history beyond CC's 7-day window and for cross-project slicing; use `/usage` for ground truth on the last 24h/7d.

## Output Format

Present results as clean markdown tables. Include counts, percentages, and averages. If a file doesn't exist, note that no data has been collected yet for that category.

## Related Skills

- `ork:memory remember` - Store project knowledge
- `ork:doctor` - Health check diagnostics
