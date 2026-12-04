---
paths:
  - "src/agents/**"
---

# Agent Authoring Rules

## Required Frontmatter
- `name` (kebab-case, must match filename)
- `description` (third person, concise — Claude uses this for agent selection)
- `model`: fable | opus | sonnet | haiku | inherit (vocabulary: src/hooks/src/lib/models.vocab.json — premium tiers fable/opus are reserved for high-complexity agents, enforced by test-agent-model-tool-correlation.sh). Under `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` (CC 2.1.257) every `model:` pin is ignored at spawn time; the field stays the authoring policy, not a runtime guarantee
- `tools`: array of tool names — e.g. Read, Write, Edit, Bash, Grep, Glob, Agent(sub-name)
- `skills`: array of skill names the agent can access

## House Keys Live Under `metadata` (m3)
Ork-only keys are not Claude Code subagent keys, so they sit under `metadata:` as quoted strings (G1, `scripts/check-frontmatter.py`). The shared parsers (`scripts/lib/parse-frontmatter.js`, `scripts/_build-docs-generate.py`) lift them back for the build and tests.
- `category: "backend"` (required; drives the agent index and docs)
- `taskTypes: "build, review"`, `keywords: "a, b, c"` (comma-joined lists)
- `examplePrompts: "first prompt | second prompt"` (exactly 2, joined with ` | ` because prompts hold commas)
- `critical_system_reminder: "..."` (optional). Informational only: no hook reads it at spawn (the old subagent-context-stager was removed in #2376)
- `required_mcp_servers: "name1, name2"` (optional). Informational only: nothing checks it at spawn
- `context:` is gone. There is no Claude Code evidence that a subagent reads it (it is a skill key), so do not add it to agents.

## Memory Scope and MCP Grants
- `memory:` is `project` unless there is a reason. `user` shares one memory directory across all of a person's repositories and can carry private-repository facts into a public-repository session, so a move to `user` is a per-agent maintainer decision (#3132). The per-agent matrix is `docs/site/content/docs/agents/memory-scopes.mdx`; `scripts/check-docs-facts.mjs` fails when a row disagrees with an agent's `memory:` line, so update the row in the same change.
- The `tools:` list is the only MCP grant. Do not add `mcpServers:`: Claude Code ignores it for plugin agents, and `tests/performance/test-mcp-overhead.sh` fails on it. An agent "uses" a server when `tools:` has an `mcp__<server>__` entry.

## Optional Flags
- `background: true`: agent never needs interactive results (fire-and-forget)
- `isolation: worktree`: allowlist only (`git-operations-engineer`, `release-engineer`, #4557). It is forced on every spawn and breaks spawns from a non-git cwd; writers get `Agent(isolation="worktree")` from the caller instead
- `maxTurns: N`: conversation turn limit
- `disallowedTools: [...]` — deny-list. CC 2.1.178 **fixed** MCP server-level specs (`mcp__server`, `mcp__server__*`, `mcp__*`) being silently ignored in subagents; they now enforce at spawn. Use `disallowedTools: [mcp__*]` to scope MCP access for a background/untrusted subagent.

## Agent-scoped `hooks:` (CC ≥ 2.1.116)
Hooks declared in agent frontmatter fire in both contexts: spawned-as-subagent (Task tool) AND main-thread (`claude --agent <name>`). Write hooks context-agnostic — validate `tool_input`, apply policy, log with `CLAUDE_AGENT_ID` (defaults to `'unknown'`). Do not branch on "am I a subagent?".

## Decision Guide
- Heavy writes (build, refactor)? → caller passes `isolation="worktree"` per spawn
- Fire-and-forget (research, eval)? → `background: true`
- Needs user interaction? → neither flag
- Spawns subagents? → add `Agent(sub-name)` to tools

## After Changes
- Update `manifests/ork.json` + CLAUDE.md agent count
- Run: `npm run build && npm run test:agents`
