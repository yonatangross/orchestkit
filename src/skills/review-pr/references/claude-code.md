# Claude Code adapter: review-pr

Slash invoke: `/ork:review-pr`

The optional ork-guards plugin watches for this skill in Claude Code. During a review, the gate checks Bash, Write, Edit, NotebookEdit, PowerShell, Monitor, RemoteTrigger and every MCP tool on a server whose name contains GitHub, regardless of case. It does not cover other MCP servers, WebFetch, WebSearch, workflows, agent launches, child sessions or gh invoked through other tools. The skill registers no hooks.

Session chain files live at `.claude/chain/` (state.json, decisions.json, capabilities.json).
Other hosts should persist equivalent run state in their own session store.

Reviewers: every reviewer, refuter and checker is the read-only `ork:review-reader` agent type, started by the review workflows only (no Agent tool or Agent Teams mode). Portable body text uses the skill name.

Lines that still mention a Claude-only path in the body:

```
Host-neutral workflow. Invoke by skill name (`review-pr`). Claude Code slash routing, optional review checks, and `.claude/chain` live in `references/claude-code.md`.
Write(".claude/chain/capabilities.json", { memory, timestamp })
```
