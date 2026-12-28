# Cost Estimation

Estimate token costs from CC's `~/.claude/stats-cache.json` using model-specific pricing.

## Pricing Table (Dec 2026)

Authoritative source: `src/hooks/src/lib/models.vocab.json` (`pricing`). Keep in sync.

| Model | Input/MTok | Output/MTok | Cache Read/MTok | Cache Write/MTok |
|-------|-----------|------------|----------------|-----------------|
| claude-fable-5-1 | $10.00 | $50.00 | $0.25 | $12.50 |
| claude-opus-5-6 | $4.00 | $20.00 | $0.20 | $5.00 |
| claude-opus-5-5 | $4.00 | $20.00 | $0.20 | $5.00 |
| claude-opus-5 | $5.00 | $25.00 | $0.50 | $6.25 |
| claude-opus-4-8 | $5.00 | $25.00 | $0.50 | $6.25 |
| claude-sonnet-5-6 | $2.00 | $10.00 | $0.10 | $2.50 |
| claude-sonnet-5-5 | $2.00 | $10.00 | $0.10 | $2.50 |
| claude-sonnet-5 (legacy) | $2.00 | $10.00 | $0.20 | $2.50 |
| claude-sonnet-4-6 | $3.00 | $15.00 | $0.30 | $3.75 |
| claude-haiku-5-5 (prompts through 100K tokens) | $0.10 | $0.50 | $0.01 | $0.125 |
| claude-haiku-5-5 (prompts over 100K tokens) | $0.50 | $2.50 | ? | ? |
| claude-haiku-4-5 | $1.00 | $5.00 | $0.10 | $1.25 |
| gemini-3.8-flash | $0.75 | $3.75 | $0.075 | $0.75 |

> `gemini-3.8-flash` (Google, GA 2026-09-02) is the first non-Claude row. It is priced so gateway or managed-override usage lands on its own row instead of the sonnet fallback. The figures are a promo through 2026-12-31; Google doubles them to $1.50 / $7.50 / $0.15 on 2027-01-01, so re-stamp the vocab row and this mirror that day. Cache write is the input rate (Google bills cache creation at input plus per-hour storage, no write premium). `gemini-3.8-flash-cyber` is not available: gated behind the Fairwind Program, not GA, no public price, no row.

> `claude-sonnet-5-6` is the current `sonnet` alias target and unknown-model fallback. [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing.md) lists the same rates for each family’s 5.6 and 5.5 versions. Batch input and output cost half the standard rates. Cache writes here cover five minutes.

> `claude-sonnet-5` is $2/$10 per MTok. This was the launch rate and was scheduled to rise to $3/$15 on 2026-09-01, so this table carried the higher sticker on purpose. The 2026-08-10 platform release notes cancelled that increase and made $2/$10 standard, so the sticker was wrong from that date until it was corrected on 2026-08-21. Note that `claude-sonnet-4-6` stays at $3/$15; the two Sonnets no longer share a price.

> **Verify before quoting.** Prices here are a mirror of `src/hooks/src/lib/models.vocab.json` (`pricing`), which is authoritative. A dated expiry note used to guard this table, but it guarded the wrong risk: the rate changed by being made permanent, months before the expiry date it was watching. Re-check the vocab rather than trusting a future date to be the only way this can go stale.

## Cost Formula

```
cost = (input_tokens / 1M * input_price)
     + (output_tokens / 1M * output_price)
     + (cache_read_tokens / 1M * cache_read_price)
     + (cache_write_tokens / 1M * cache_write_price)
```

**Cache savings** = cost if all cache reads were full-price input minus actual cost.

Cache reads only happen while the prefix holds. On Claude, keep the `tools` array fixed as first sent; a changed top-level array breaks the cached prefix (and, on earlier models Opus 5.5, Sonnet 5.5 and Fable 5.1, invalidates later thinking blocks).

On [Opus 5.6](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide.md) and [Sonnet 5.6](https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide.md), changing tools, the system prompt or messages before a returned thinking block triggers HTTP 400 by default. Append new turns instead.

**Haiku 5.5 is a lower bound.** `stats-cache.json` totals are aggregated by model, so a prompt's size is not known and the formula uses the base rates. A prompt over 100K tokens is billed at up to 5x those rates.

## All-Time Model Usage Query

```bash
jq '.modelUsage | to_entries | map({
  model: .key,
  input: .value.inputTokens,
  output: .value.outputTokens,
  cache_read: .value.cacheReadInputTokens,
  cache_write: .value.cacheCreationInputTokens
})' ~/.claude/stats-cache.json
```

## Daily Costs (Last 7 Days)

```bash
jq '.dailyModelTokens[-7:] | .[] | {date: .date, tokens: .tokensByModel}' ~/.claude/stats-cache.json
```

Note: `dailyModelTokens` only has total tokens per model, not split by type. Estimate with 70% input / 30% output ratio as a rough average for CC usage.

## Presentation Format

```markdown
## Token Cost Estimate

| Model | Input Tokens | Output Tokens | Cache Read | Cache Write | Est. Cost |
|-------|-------------|--------------|------------|-------------|-----------|
| claude-opus-4-6 | 5.2M | 1.4M | 42.0M | 2.1M | $16.20 |
| claude-sonnet-4-6 | 200K | 50K | -- | -- | $1.85 |
| **Total** | | | | | **$18.50** |

**Cache savings:** $8.20 (what it would cost without prompt caching)

### Daily Costs (Last 7 Days)
| Date | Est. Cost |
|------|-----------|
| Feb 12 | $2.10 |
| Feb 13 | $1.85 |
| **Total** | **$18.50** |
```

## Pricing Source and Overrides

The only price table OrchestKit ships is `pricing` in `src/hooks/src/lib/models.vocab.json`, pinned to the table baked into the Claude Code binary by `scripts/check-model-pricing-tiers.mjs`. Every estimate in this skill is a list-price estimate from that table.

No OrchestKit code reads a user or an organisation override any more (the `cost-estimator.ts` module that did, and `~/.claude/orchestkit-pricing.json` with it, is gone). So an estimate here can differ from what Claude Code itself reports:

- An organisation that sets `modelPricing` (per-model overrides, then a multiplier) in the managed settings file gets those rates in Claude Code's `/cost`. This skill does not apply them.
- A user-level pricing file is not read.

When the user asks for the figure their organisation is billed, say the estimate is at list price and point to `/cost` for the host's own number. Do not apply a multiplier or an override yourself.
