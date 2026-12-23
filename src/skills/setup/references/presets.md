# Presets

Quick-start configurations for different use cases. This is the one presets reference: `setup --preset` and `setup --configure` (Step 1) both read it.

Counts say `all` on purpose. The installed totals change with each release; run `claude plugin details ork` for the live skill and agent numbers. Presets never install or configure guards. For hooks only, offer `/plugin install ork-guards@orchestkit` and wait for explicit consent.

## Preset Matrix

| Preset | Skills | Agents | Use Case |
|--------|--------|--------|----------|
| **complete** | all | all | Full power, recommended for most users |
| **standard** | all | 0 | No agent delegation, lower token cost (spawn agents by hand) |
| **lite** | 8 | 0 | Essential workflow only: commit, implement, verify, fix-issue, create-pr, review-pr, memory, help |
| **monorepo** | all | all | Complete + monorepo workspace detection enabled |

## Lite Preset Skills

The essential skills for any project:

1. `commit`: Conventional commits
2. `implement`: Feature implementation with parallel agents
3. `verify`: Test and grade implementations
4. `fix-issue`: GitHub issue resolution
5. `create-pr`: PR creation with validation
6. `review-pr`: PR review with parallel agents
7. `memory`: Store (`/ork:memory remember`), search and recall past decisions
8. `help`: Skill directory

## Saved Shape

`/ork:setup --configure` saves the choice to `~/.claude/plugins/orchestkit/config.json`. The shape is the same for every preset; only the values differ.

```json
{
  "version": "1.0.0",
  "preset": "standard",
  "skills": { "ai_ml": true, "backend": true, "frontend": true, "testing": true, "security": true, "devops": true, "planning": true },
  "agents": { "product": false, "technical": false },
  "commands": { "enabled": true },
  "mcps": { "context7": false, "sequential_thinking": false, "memory": false }
}
```

Values per preset (anything not listed stays as in the example above):

| Preset | `skills` | `agents` | `commands` |
|--------|----------|----------|------------|
| complete | all true | `product` and `technical` true | enabled |
| standard | all true | both false | enabled |
| lite | `testing`, `security`, `planning` true; the rest false | both false | enabled |
| monorepo | as complete | as complete | enabled, with monorepo detection |

## Applying a Preset

```bash
/ork:setup --preset complete
/ork:setup --preset lite
```

Presets set the base, then the user can toggle individual categories on or off.
