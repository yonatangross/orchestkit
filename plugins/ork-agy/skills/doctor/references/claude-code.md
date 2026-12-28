# Claude Code adapter: doctor

Slash invoke: `/ork:doctor`

Session chain files live at `.claude/chain/` (state.json, decisions.json, capabilities.json).
Other hosts should persist equivalent run state in their own session store.

Agent spawn form, when used: `Agent(ork:...)` is Claude Code. Portable body text uses the skill name.

Lines that still mention a Claude-only path in the body:

```
Host-neutral workflow. Invoke by skill name (`doctor`). Claude Code slash routing and `.claude/chain` live in `references/claude-code.md`.
1. Resolve the configured effort, in order: `.claude/settings.json` → `effort`, then `$CLAUDE_EFFORT` (Claude Code sets it for Bash commands since 2.1.133), then any `.claude/chain/*.json` entry that explicitly set `effort: xhigh`. No `xhigh` anywhere means pass, no output.
```
