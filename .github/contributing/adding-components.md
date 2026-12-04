# Adding skills, agents, upstream references and hooks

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

### Adding New Hooks

Hooks are **TypeScript**, under `src/hooks/src/<category>/<name>.ts`, dispatched
through `run-hook.mjs`. They are not bash scripts.

> This section previously described a bash system with a top-level `hooks/`
> directory, `../_lib/common.sh`, and registration in `.claude/settings.json`.
> None of those exist. Following it produced a hook that never ran — the exact
> #959 dead-hook class warned about below. `CLAUDE.md` and
> `.claude/rules/hooks-development.md` were already correct; this file was not.

#### 1. Write the handler

`src/hooks/src/<category>/<name>.ts`, exporting a function that takes
`HookInput` and returns a `HookResult`:

```ts
import type { HookInput, HookResult, HookContext } from '../../types.js';
import { outputSilentSuccess, outputDeny } from '../../lib/common.js';
import { NOOP_CTX } from '../../lib/context.js';

export function myHook(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  // Guard at the TOP: fast exit for anything this hook does not handle.
  if (!input.tool_input?.command) return outputSilentSuccess();
  return outputSilentSuccess();
}
```

Use the output builders rather than hand-rolling JSON: `outputSilentSuccess()`,
`outputDeny(reason)`, `outputPreToolAdvisory(text)`, `outputAllowWithContext(text)`.

Picking between the last two matters. `outputAllowWithContext` sets
`permissionDecision: 'allow'`, which **skips the permission prompt** — do not
use it to deliver a mere advisory. `outputPreToolAdvisory` informs without
granting anything.

#### 2. Register it in BOTH places

```
src/hooks/hooks.json                 <- when CC invokes it
src/hooks/src/entries/<event>.ts     <- what the dispatcher resolves it to
```

**These are a pair.** In `hooks.json` but missing from the entries map dispatches
to nothing; in the entries map but missing from `hooks.json` is never invoked.
Either way it fails silently. That asymmetry is the #959 class and has cost this
repo months of lost telemetry more than once.

#### 3. Build, re-stamp, record

```bash
cd src/hooks && npm run build
bash bin/validate-counts.sh          # counts live in hooks.json's description
```

Then add a `Registry changelog` entry in `src/hooks/README.md` — `hooks.json`
mandates that history lives there, not in the JSON.

#### Hook categories

| Directory | Purpose |
|-----------|---------|
| `pretool/` | Validate before tool execution |
| `posttool/` | Act after tool execution |
| `permission/` | Auto-approve safe operations |
| `lifecycle/` | Session start/end |
| `stop/` | Conversation end handlers |

#### Test it

```bash
cd src/hooks && npx tsc --noEmit -p tsconfig.json

## Run the real hook end to end and read its decision:
echo '{"tool_name":"Bash","tool_input":{"command":"ls"}}' \
  | node src/hooks/bin/run-hook.mjs pretool/bash/<name>
```

Note `run-hook.mjs` always exits 0 and returns its verdict as JSON on stdout, so
assert on the payload, never on the exit code. For `PreToolUse` it also strips
`additionalContext` (CC does not read it for that event, #1794) and routes
advisory text through `systemMessage`.
