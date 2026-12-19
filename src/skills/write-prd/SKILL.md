---
name: write-prd
license: MIT
compatibility: "Claude Code 2.1.350+."
description: "Writes a PRD: 8-section template, user stories, acceptance criteria. Use when asked to write a PRD or user stories. Not for a business case (use business-case)."
context: fork
# user-typed commands stay interactive; CC >= 2.1.218 backgrounds forks by default (#3093)
background: false
user-invocable: true
argument-hint: "product name or feature"
metadata:
  owner-agent: "product-strategist"
  category: document-asset-creation
  version: "2.0.1"
  author: "OrchestKit"
  complexity: "medium"
  tags: "prd, requirements, user-story, acceptance-criteria, invest, value-proposition, go-no-go"
allowed-tools: "Read Write Edit Glob Grep Bash WebFetch WebSearch AskUserQuestion TaskCreate TaskUpdate Agent"
triggers:
  keywords: [prd, "product requirements", "requirements document", "requirements for", "define the requirements", "user stories", "acceptance criteria", "product spec", "formal spec", "prd to goal", "goal from prd", "convert prd to goal", "/goal from issue", "decompose acceptance criteria"]
  examples:
    - "write a PRD for the SSO invite flow"
    - "create a product requirements document for billing"
    - "i need user stories and acceptance criteria for the dashboard"
  anti-triggers: [implement, build, brainstorm, explore, review]
---

# PRD — Product Requirements Document

Translate product vision and research into clear, actionable engineering specifications. Produces `PRD-[product-name].md` output files following an 8-section structure.

**Output file naming:** `PRD-[product-name].md` (e.g., `PRD-sso-invite-flow.md`)

## Argument Resolution

```python
ARGS = "$ARGUMENTS"
if ARGS.split()[:1] == ["goal"]:
    # Goal mode: turn a PRD, issue#N or spec file into one /goal line.
    # Do not run STEP 0 or the PRD questionnaire.
    SOURCE = ARGS.split(maxsplit=1)[1] if len(ARGS.split()) > 1 else ""
    Read("${CLAUDE_SKILL_DIR}/references/prd-to-goal/guide.md")  # then follow it with SOURCE
else:
    PRODUCT = ARGS  # Product name or feature, e.g., "SSO invite flow"
```

`goal <prd-file | issue#N | spec-path>` is goal mode (see "Goal mode" below). Any other argument is the product name.

## STEP 0: Scope Clarification

```python
AskUserQuestion(
  questions=[{
    "question": "What type of PRD?",
    "header": "PRD Scope",
    "options": [
      {"label": "Full PRD (Recommended)", "description": "All 8 sections with research, stories, and release plan"},
      {"label": "Lightweight spec", "description": "Summary, objectives, user stories only"},
      {"label": "User stories only", "description": "INVEST stories with acceptance criteria"},
      {"label": "Update existing PRD", "description": "I have a PRD file to iterate on"}
    ],
    "multiSelect": false
  }]
)
```

## Task Management

```python
# 1. Create main task IMMEDIATELY
TaskCreate(subject="Write PRD: {PRODUCT}", description="8-section PRD with user stories and acceptance criteria", activeForm="Writing PRD for {PRODUCT}")

# 2. Create subtasks for each phase
TaskCreate(subject="Scope clarification", activeForm="Clarifying PRD scope")                       # id=2
TaskCreate(subject="Research and memory check", activeForm="Researching prior PRDs")               # id=3
TaskCreate(subject="Draft 8-section PRD", activeForm="Drafting PRD sections")                      # id=4
TaskCreate(subject="Write user stories and acceptance criteria", activeForm="Writing user stories") # id=5
TaskCreate(subject="Write output file", activeForm="Writing PRD file")                             # id=6

# 3. Set dependencies for sequential phases
TaskUpdate(taskId="3", addBlockedBy=["2"])  # Research needs scope first
TaskUpdate(taskId="4", addBlockedBy=["3"])  # Drafting needs research context
TaskUpdate(taskId="5", addBlockedBy=["4"])  # Stories need draft structure
TaskUpdate(taskId="6", addBlockedBy=["5"])  # Output needs all sections done

# 4. Update status as you progress
TaskUpdate(taskId="2", status="in_progress")  # When starting
TaskUpdate(taskId="2", status="completed")    # When done — repeat for each subtask
```

## Memory Integration

```python
# Search memory files for prior PRDs and product decisions
Bash(command='node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" search "{PRODUCT} PRD requirements" --limit 5')

# After PRD is written, offer to store key decisions as a memory file
# Writes need the user's yes: ask first, write only on yes
AskUserQuestion(questions=[{"question": "Save the PRD decisions as a memory file?", "header": "Memory", "multiSelect": False,
  "options": [{"label": "Save", "description": "Write one memory file plus its MEMORY.md line"}, {"label": "Skip", "description": "Keep nothing"}]}])
# On Save only:
Bash(command='node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" remember --type project --name "PRD {product-slug}" --description "PRD for {PRODUCT}. Key objectives: ..."')
```

## The 8-Section PRD Template

Load `Read("references/prd-template.md")` for the full template with all 8 sections (Summary, Contacts, Background, Objective, Market Segments, Value Propositions, Solution, Release), priority levels, and NFR categories.

## User Stories & Acceptance Criteria

Load `Read("references/user-stories-guide.md")` for INVEST criteria, story format, Gherkin acceptance criteria, and Definition of Ready/Done.

## Value Proposition Canvas

Load `Read("references/value-prop-canvas-guide.md")` for the canvas template and fit check process. Every Value Map item must correspond to a Job, Pain, or Gain.

## Go/No-Go Gate Criteria

Load from rules: `Read("rules/strategy-go-no-go.md")` for stage gate criteria and scoring thresholds (Go >= 7.0 | Conditional 5.0-6.9 | No-Go < 5.0).

## Rules (Load On-Demand)

- [research-requirements-prd.md](rules/research-requirements-prd.md) — INVEST user stories, PRD template, priority levels, DoR/DoD
- [strategy-value-prop.md](rules/strategy-value-prop.md) — Value proposition canvas, JTBD framework, fit assessment
- [strategy-go-no-go.md](rules/strategy-go-no-go.md) — Stage gate criteria, scoring, build/buy/partner decision matrix

## References

- [output-templates.md](references/output-templates.md) — Structured JSON output schemas for PRD, business case, and strategy artifacts
- [value-prop-canvas-guide.md](references/value-prop-canvas-guide.md) — Detailed value proposition canvas facilitation guide

## Output

After generating the PRD, write it to disk:

```python
Write(f"PRD-{product_slug}.md", prd_content)
TaskUpdate(status="completed")
```

> **Plan-mode filenames (CC 2.1.111+):** If this skill enters plan mode (via `EnterPlanMode`) before writing the PRD, CC 2.1.111 names the resulting plan file after the prompt stem rather than random words. To get a clean filename, include the product slug in the plan-mode prompt (e.g. `EnterPlanMode("PRD: authentication-rework")` → `plans/prd-authentication-rework.md`). Before 2.1.111, plan filenames were `plans/swift-cobra.md` etc. — review and rename as needed.

## Chain: Next Steps

After PRD is approved, decompose its acceptance criteria into a runnable goal, then implement:

```
/ork:write-prd goal PRD-{product-slug}.md   # → one copy-pasteable `/goal until …, or stop after N turns` line
implement PRD-{product-slug}.md
```

Goal mode reduces the Go/No-Go gate + acceptance criteria below into a single AND-joined boolean assertion, so the PRD drives an autonomous `/goal` run rather than a manual read-through.

## Goal mode (was the prd-to-goal skill)

Turns a PRD, issue (`issue#N`) or spec file into one copy-paste `/goal` line of AND-joined boolean checks, `/goal until ..., or stop after N turns`. Use it when running `/goal` against a spec; it is also the engine of the `optimize` route in `ork:auto`, through its loop recipe library (`references/prd-to-goal/references/recipe-library.md`).

Read it with `Read("references/prd-to-goal/guide.md")`. A bare path inside that guide (`references/`, `rules/`, `scripts/`, `checklists/`, `examples/`) is relative to `references/prd-to-goal/`; its `Read()` calls spell out `${CLAUDE_SKILL_DIR}` or `${CLAUDE_PLUGIN_ROOT}`.

## Related Skills

- Goal mode (`references/prd-to-goal/guide.md`): reduce this PRD's acceptance criteria to a single `/goal until …, or stop after N turns` line
- `ork:implement` — Execute the implementation plan from the PRD
- `ork:brainstorm` — Explore solution alternatives before committing to PRD scope
- `ork:assess` — Rate PRD quality and completeness

---

**Version:** 2.0.0
