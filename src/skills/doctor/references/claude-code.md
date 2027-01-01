# Claude Code adapter: doctor

Slash invoke: `/ork:doctor`

Session chain files live at `.claude/chain/` (state.json, decisions.json, capabilities.json).
Other hosts should persist equivalent run state in their own session store.

Agent spawn form, when used: `Agent(ork:...)` is Claude Code. Portable body text uses the skill name.

Lines that still mention a Claude-only path in the body:

```
Host-neutral workflow. Invoke by skill name (`doctor`). Claude Code slash routing and `.claude/chain` live in `references/claude-code.md`.
1. Identify the requested level for the run in question. Check the current chain entry (`.claude/chain/*.json`, `effort`) and the applicable `effortLevel` in project, local, user or managed settings. Include per-model `modelSettings` saved by `/effort` and any `CLAUDE_CODE_EFFORT_LEVEL` override. Name the source. If the request is unclear or is not explicitly `xhigh`, stay quiet.
2. Do not compare the request with `$CLAUDE_EFFORT`. Doctor runs with `effort: low`, so inside this check the variable holds doctor's own level. To see the level that ran, the user can ask Claude Code to run `echo $CLAUDE_EFFORT` in a new message.
```
