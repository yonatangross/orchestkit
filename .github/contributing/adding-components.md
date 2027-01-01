# Adding skills, agents and upstream references

Moved out of CONTRIBUTING.md so the contributor guide stays short. The rules are unchanged. Start from [CONTRIBUTING.md](../../CONTRIBUTING.md) for setup, branch naming and the required checks.

### Adding New Skills

Skills use the native flat SKILL.md structure (introduced in CC 2.1.59, current minimum CC 2.1.108).

**Important:** Create skills in `src/skills/`, not `skills/` (which is a symlink).

#### 1. Create Skill Directory

```bash
mkdir -p src/skills/your-skill-name/references
```

#### 2. Create SKILL.md (Required)

Create `src/skills/your-skill-name/SKILL.md`:

```markdown
---
name: your-skill-name
description: Brief description for skill discovery
tags: [keyword1, keyword2, keyword3]
---

## Your Skill Name

Brief description of what this skill provides.

### When to Use

- Use case 1
- Use case 2

### Key Patterns

#### Pattern 1
Explanation and code example.

#### Pattern 2
Explanation and code example.

### Best Practices

- Practice 1
- Practice 2

### Anti-Patterns

- What NOT to do
```

#### 3. Add References (Optional)

Create specific implementation guides in `references/`:
- `src/skills/your-skill-name/references/implementation-guide.md`
- `src/skills/your-skill-name/references/advanced-patterns.md`

#### 4. Add Templates (Optional)

Create code templates in `assets/`:
- `src/skills/your-skill-name/assets/component-template.py`
- `src/skills/your-skill-name/assets/test-template.py`

#### 5. Add to Plugin Manifest

Add your skill to the manifest (`manifests/ork.json`) — the build script uses `"skills": "all"`:

```bash
vim manifests/ork.json
```

#### 6. Build and Validate

```bash
## Build plugins to include your new skill
npm run build

## Validate structure
npm run test:skills

## Test locally
/plugin marketplace add file://$(pwd)
/plugin install ork@orchestkit
/ork:doctor
```

### Adding New Agents

Agents are specialized AI personas defined in markdown.

**Important:** Create agents in `src/agents/`, not `agents/` (which is a symlink).

#### 1. Create Agent File

Create `src/agents/your-agent.md`:

```markdown
## Your Agent Name

### Role
Brief description of the agent's specialized role.

### Capabilities
- Capability 1
- Capability 2

### Tools Available
- Tool 1
- Tool 2

### Workflow
How the agent approaches tasks.

### Success Criteria
What constitutes successful completion.

### Model Preference
haiku | sonnet | opus
```

#### 2. Task Management Section (Required for agents with task tools)

Agents that include `TaskCreate`, `TaskUpdate`, or `TaskList` in their `tools:` array must have a Task Management section:

```markdown
### Task Management
For multi-step work (3+ distinct steps), use CC 2.1.16 task tracking:
1. `TaskCreate` for each major step with descriptive `activeForm`
2. `TaskGet` to verify `blockedBy` is empty before starting
3. Set status to `in_progress` when starting a step
4. Use `addBlockedBy` for dependencies between steps
5. Mark `completed` only when step is fully verified
6. Check `TaskList` before starting to see pending work
```

#### 3. Add to Plugin Manifest

Both plugins use `"agents": "all"`, so new agents are automatically included. No manifest edit needed.

#### 4. Build and Test

```bash
## Build plugins to include your new agent
npm run build

## Validate agents
npm run test:agents

## Test locally
/plugin marketplace add file://$(pwd)
/plugin install ork@orchestkit

## Test agent spawning (in Claude Code)
## Use Task tool with subagent_type: "your-agent"
```

#### Agent Taxonomy Fields (for docs generation)

All agents require these fields for the auto-generated `agents-data.ts`. They are ork house keys, not Claude Code subagent keys, so they live under `metadata:` as quoted strings (m3, `scripts/migrate-agent-frontmatter-m3.py`); the shared parser (`scripts/lib/parse-frontmatter.js`) splits them back into lists:

| Field (under `metadata`) | Stored as | Description |
|-------|------|-------------|
| `category` | string | Agent index group, for example `backend` |
| `taskTypes` | `"a, b"` | What the agent does: `build`, `review`, `debug`, `test`, `deploy`, `design`, `research`, `document`, `optimize`, `secure`, `plan` |
| `keywords` | `"a, b, c"` | Search terms for the agent selector (3-8 keywords) |
| `examplePrompts` | `"first \| second"` | Exactly 2 example prompts, joined with ` \| ` because a prompt may hold commas |

```yaml
metadata:
  category: "frontend"
  taskTypes: "build"
  keywords: "react, typescript, component"
  examplePrompts: "Build a data table with sorting, filtering, and pagination | Create a multi-step form"
```

Agents carry no `context:` key (it is a skill key; nothing shows Claude Code reads it on a subagent). These fields are validated by `tests/agents/test-agent-frontmatter.sh`.

### Vendor Upstream Skills (Option E)

OrchestKit references Vercel Labs skills as upstream API documentation, deposited as `references/upstream-*.md` inside our own skill directories.

#### How it works

```
vendor/vercel-skills/mapping.json  → defines 37 refs across 4 Vercel repos
scripts/sync-vercel-skills.sh      → fetches + deposits into src/skills/*/references/
vendor/vercel-skills/manifest.json → tracks content hashes for dedup
```

#### Adding a new upstream reference

1. Add entry to `vendor/vercel-skills/mapping.json`:
   ```json
   { "repo": "vercel-labs/json-render", "skill_path": "skills/new-skill", "target_skill": "json-render-catalog", "ref_filename": "upstream-new.md" }
   ```
2. Run `bash scripts/sync-vercel-skills.sh`
3. Verify: `bash scripts/sync-vercel-skills.sh --check`
4. Commit the mapping, manifest, and new reference file together

#### Modes

- `--check` — verify all refs exist on disk (used in CI)
- `--dry-run` — show what would change without writing
- No flag — fetch and sync (requires network)

### Hooks

OrchestKit ships no hooks since 13.0.0. `scripts/ci/check-no-hooks.sh` fails CI when a
hook file, a `hooks` manifest key or a `hooks:` frontmatter key comes back. A mod under
`mods/` is a separate plugin and may use function hooks.
