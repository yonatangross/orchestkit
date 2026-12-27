# Brainstorming Phase Workflow

Detailed instructions for the 7-phase brainstorming process.

## Phase 0: Project Context Discovery & Agent Selection

**Goal:** Detect project tier, then identify topic domain and select relevant agents.

### Step 0: Detect Project Tier

Before analyzing the topic, classify the project into one of 6 tiers (see `../../implement/references/tier-classification.md`). This tier becomes the **complexity ceiling** for all ideas generated in later phases.

**Tier impacts on brainstorming:**
- **Tier 1-2 (Interview/Hackathon):** Skip complex patterns entirely. Ideas should focus on simplicity and directness. Limit to 5 ideas max.
- **Tier 3 (MVP):** Prefer managed services and monolith patterns. Flag any microservice or event-driven idea as OVERKILL.
- **Tier 4-5 (Growth/Enterprise):** Full brainstorming with all patterns available.
- **Tier 6 (Open Source):** Focus on API design, extensibility, and backwards compatibility.

**Include tier context in EVERY agent prompt:**
```
PROJECT TIER: {tier_name} (Tier {N})
COMPLEXITY CEILING: {ceiling_description}
Do NOT suggest patterns above this tier's architecture ceiling.
```

### Step 1: Classify Topic Keywords

| Domain | Keywords to Detect |
|--------|-------------------|
| **Backend/API** | api, endpoint, REST, GraphQL, backend, server, route |
| **Frontend/UI** | UI, component, React, frontend, page, form, dashboard |
| **Database** | database, schema, query, SQL, PostgreSQL, migration |
| **Auth/Security** | auth, login, JWT, OAuth, security, permission, role |
| **AI/LLM** | AI, LLM, RAG, embeddings, prompt, agent, workflow |
| **Performance** | performance, slow, optimize, cache, speed, latency |
| **Testing** | test, coverage, quality, e2e, unit, integration |
| **DevOps/Infra** | deploy, CI/CD, Docker, Kubernetes, infrastructure, terraform, pipeline |
| **Design/UI System** | design system, tokens, theme, component library, Stitch, Figma, mockup, palette |
| **Product/Business** | product, strategy, pricing, business model, market, prd, roadmap, competitive, growth |
| **Event-Driven** | event, event-driven, kafka, stream, pubsub, event-sourcing, cqrs, saga, queue |
| **Data Pipeline** | data pipeline, etl, batch, ingestion, embeddings pipeline, chunking, vector |

### Step 2: Select Agents

| Detected Domain | Primary Agents | Skills to Read |
|-----------------|----------------|----------------|
| Backend/API | `backend-system-architect`, `security-auditor` | api-design-framework |
| Frontend/UI | `frontend-ui-developer` | design-system-starter |
| Database | `backend-system-architect` | database-schema-designer |
| Auth/Security | `security-auditor`, `backend-system-architect` | auth-patterns |
| AI/LLM | `llm-integrator`, `workflow-architect` | rag-retrieval |
| Performance | `frontend-performance-engineer` | performance |
| Design/UI System | `design-system-architect`, `component-curator`, `frontend-ui-developer` | design-to-code (with its extract mode), component-search |
| DevOps/Infra | `infrastructure-architect`, `ci-cd-engineer` | devops-deployment |
| Product/Business | `product-strategist`, `web-research-analyst` | user-research, browser-tools |
| Event-Driven | `event-driven-architect`, `backend-system-architect` | none |
| Data Pipeline | `data-pipeline-engineer`, `llm-integrator` | none |

**Always include:** `workflow-architect` (system design perspective) + `test-generator` (testability assessment)

---

## Phase 1: Memory + Codebase Context

```python
# Check memory files for past decisions
Bash(command='node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" search "{topic}" --limit 5')

# Quick codebase scan (PARALLEL)
Grep(pattern="{keywords}", output_mode="files_with_matches")
Glob(pattern="**/*{topic}*")
```

---

## Phase 2: Divergent Exploration

**CRITICAL:** Generate 10+ ideas WITHOUT filtering. Quantity over quality.

**Default: the Workflow at effort low.** Phase 2 is the one phase that runs at `low` (claude.dev "Spending your effort": low for in-the-loop brainstorming). Only a Workflow `agent()` call takes a per-call effort, so the generators run there:

```python
Workflow(
  name="ork:brainstorm-diverge",
  args={"topic": TOPIC, "tier": tier_name, "ceiling": ceiling_description,
        "agents": selected_agents,          # Phase 0 Step 2; workflow-architect + test-generator are added if missing
        "constraints": constraints_answer,  # STEP 0a Q2
        "minIdeas": 10, "modelOverride": None}
)
# Returns {ideas[], perspectives[], short, toppedUp, reasons[]}. Every generator ran at
# effort low; no idea carries a score. Show the ideas, relay every reason line
# (short pool, missing perspective, duplicate-only perspective, partial ideas), then go to Phase 3 at the session effort.
```

**Fallback (Workflow tool unavailable, or Agent Teams debate mode):** launch the generators with the Agent tool, all in ONE message. These run at each agent's own frontmatter effort, because the Agent tool has no per-call effort; say so in the Phase 2 output.

**Refused workflow rule:** if the Workflow call is refused, errors or is unavailable, the Phase 2 output's first line reads `Phase 2: brainstorm-diverge workflow not run (<refused|error|unavailable>: <reason>), fell back to <Agent Teams|Agent tool>`; the generators ran at their own frontmatter effort, not `low`, and a short pool is named as such, because the `minIdeas` top-up and `reasons` ledger in brainstorm-diverge.js did not run.

```python
Agent(subagent_type="ork:workflow-architect", prompt="...", run_in_background=True)
Agent(subagent_type="ork:security-auditor", prompt="...", run_in_background=True)
Agent(subagent_type="ork:backend-system-architect", prompt="...", run_in_background=True)
```

**Collecting results (CC 2.1.76):** When background agents complete, check for `[PARTIAL RESULT]` tag in the response. Partial results contain usable ideas but may be incomplete — include them in the idea pool but flag them for extra scrutiny in Phase 3. A `maxTurns` stop is also partial since CC 2.1.246 (summary: "stopped at its N-turn limit (partial result; continue it with SendMessage to the task-id)"); continue that agent with `SendMessage` instead of re-spawning it.

**Divergent mindset instruction for agents:**
```
PROJECT TIER: {tier_name} (Tier {N})
COMPLEXITY CEILING: {ceiling_description}

DIVERGENT MODE: Generate as many approaches as possible.
- Do NOT filter or critique ideas in this phase
- Include unconventional, "crazy" approaches
- Target: At least 3-4 distinct approaches
- CONSTRAINT: Do NOT suggest patterns marked OVERKILL for Tier {N}
```

---

## Phase 3: Keep / Discard / Crash Gate

Binary viability gate inspired by [autoresearch](https://github.com/karpathy/autoresearch). No scoring — just a fast yes/no/unknown per idea. Save detailed scoring for Phase 4.

**Time budget: 10 seconds per idea.** For each idea from Phase 2, answer ONE question: *"If we built this, would it work?"*

| Status | Criteria | Action |
|--------|----------|--------|
| **keep** | Could work with known technology for this tier | → Phase 4 |
| **discard** | Fundamentally broken, OVERKILL for tier, or duplicates a prior `discard` in experiment journal | → Drop |
| **crash** | Can't assess — missing information or ambiguous scope | → Flag for user, skip |

**Discard reasons** (tag each discard for experiment journal):
- `overkill` — exceeds project tier complexity ceiling
- `infeasible` — requires technology/resources not available
- `duplicate` — too similar to a previously discarded approach
- `untestable` — no seam for testing core logic without real services

**Experiment journal check** (if `.claude/experiments/brainstorm-{topic}.tsv` exists):
```python
# Pre-filter: skip ideas similar to previous 'discard' entries
prior = Read(f".claude/experiments/brainstorm-{topic_slug}.tsv")
# If a similar idea was discarded before, auto-discard with reason 'duplicate'
```

**Output format:**
```
Phase 3 Gate Results (N ideas → M survivors)
  ✓ keep    — JWT + Redis sessions
  ✓ keep    — Session-only with signed cookies
  ✗ discard — Custom token protocol (infeasible: reinvents OAuth)
  ? crash   — Blockchain auth (can't assess without more context)
```

---

## Phase 4: Evaluation & Rating

See `evaluation-rubric.md` for scoring criteria (7 dimensions including **testability** and **simplicity**).
See `devils-advocate-prompts.md` for challenge templates (including testing challenges).

### Composite Score Formula

```python
composite = (
    impact * 0.15 +
    (10 - effort) * 0.20 +
    (10 - risk) * 0.15 +
    alignment * 0.20 +
    testability * 0.15 +
    simplicity * 0.10 +
    innovation * 0.05
)

# Devil's advocate adjustment
if critical_concerns > 0:
    composite *= 0.7  # 30% penalty
```

See `evaluation-rubric.md` for the Simplicity scoring guide — scores net complexity change, not implementation difficulty. Removing code for equal results scores 9-10.

---

## Phase 5: Synthesis

1. Filter to top 2-3 approaches
2. Merge perspectives from all agents
3. Build comprehensive trade-off table
4. **Add test strategy per approach** (see below)
5. Present to user with scores

### Test Strategy Per Approach

For each top approach, include:

| Aspect | Details |
|--------|---------|
| **Recommended test types** | Unit, Integration, E2E, Contract, Property-based |
| **Mock boundaries** | What to mock vs. what to test with real services |
| **Infrastructure needs** | docker-compose services, testcontainers, test DBs |
| **Testing rules** | Which testing sub-skill rules apply (e.g., `cover/references/testing-e2e/rules/e2e-playwright`) |

This ensures the chosen design comes with a concrete testing plan, not just architecture.

```python
AskUserQuestion(questions=[{
  "question": "Which approach fits your needs?",
  "header": "Design Options",
  "options": [
    {"label": "Option A (7.8/10)", "description": "..."},
    {"label": "Option B (7.5/10)", "description": "..."}
  ]
}])
```

---

## Phase 6: Design Presentation

Present in 200-300 word sections:
1. Architecture Overview
2. Component Details
3. Data Flow
4. Error Handling
5. Security Considerations
6. **Test Plan** (test types, mock boundaries, infrastructure requirements)
7. Implementation Priorities

After each section: "Does this look right so far?"

**Living plan output (Phase 6.4, optional):** if the user asked for a playground or the synthesis is a
multi-wave plan, ALSO emit a living plan playground (see SKILL.md Phase 6.4) — waves from Phase 5,
scores from Phase 4, discards from Phase 3, per-item "done when" evidence. Later sessions update the
same file's `lpp-state` JSON as work executes; never fork a second file for the same plan.

```python
# Writes need the user's yes: ask first, write only on yes
AskUserQuestion(questions=[{"question": "Save this decision as a memory file?", "header": "Memory", "multiSelect": False,
  "options": [{"label": "Save", "description": "Write one memory file plus its MEMORY.md line"}, {"label": "Skip", "description": "Keep nothing"}]}])
# On Save only:
Bash(command='node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" remember --type project --success --name "decision {topic}" --description "Chose {approach} for {topic} because {rationale}"')
```
