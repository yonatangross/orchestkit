# Claude Code adapter: review-pr

Slash invoke: `/ork:review-pr`

Nothing in OrchestKit stops a post. Follow the read-only rules in SKILL.md yourself, and post only with explicit consent in this turn.

Session chain files live at `.claude/chain/` (state.json, decisions.json, capabilities.json).
Other hosts should persist equivalent run state in their own session store.

Reviewers: every reviewer, refuter and checker is the read-only `ork:review-reader` agent type, started by the review workflows only (no Agent tool or Agent Teams mode). Portable body text uses the skill name.

Lines that still mention a Claude-only path in the body:

```
Host-neutral workflow. Invoke by skill name (`review-pr`). Claude Code slash routing and `.claude/chain` live in `references/claude-code.md`.
Write(".claude/chain/capabilities.json", { memory, timestamp })
```
