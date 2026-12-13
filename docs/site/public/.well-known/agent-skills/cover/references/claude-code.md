# Claude Code adapter: cover

Slash invoke: `/ork:cover`

Session chain files live at `.claude/chain/` (state.json, decisions.json, capabilities.json).
Other hosts should persist equivalent run state in their own session store.

Agent spawn form, when used: `Agent(ork:...)` is Claude Code. Portable body text uses the skill name.

Lines that still mention a Claude-only path in the body:

```
Host-neutral workflow. Invoke by skill name (`cover`). Claude Code slash routing and `.claude/chain` live in `references/claude-code.md`.
Write(".claude/chain/capabilities.json", {
Read(".claude/chain/state.json")
```
