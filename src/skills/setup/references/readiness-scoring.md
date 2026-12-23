# Readiness Scoring

Score each applicable dimension out of ten. Divide the weighted sum by the sum of applicable weights. Without ork-guards, omit Hook Protection and divide by 0.80. Never divide by zero or lower the score for an optional install.

## Dimensions

| Dimension | Weight | Calculation |
|-----------|--------|-------------|
| **Stack Coverage** | 25% | matched_skills / relevant_skills_for_detected_stack |
| **Hook Protection** | 20% | Enabled checks divided by available checks from `/ork:doctor`. Without guards this does not apply. |
| **MCP Enhancement** | 15% | installed_mcps / recommended_mcps |
| **Memory Depth** | 15% | memory file count from `/ork:memory status` (target: 20+) |
| **Custom Skills** | 15% | custom_skills_created / suggested_customs |
| **Agent Utilization** | 10% | 1.0 if agents accessible, 0.5 if no MCPs limit capability |

## Score Presentation

```
OrchestKit Readiness Score: 6.3 / 10

  Stack Coverage  ████████░░  9/10  Python + React fully covered
  Hook Protection           Does not apply (optional guards absent)
  MCP Enhancement ██████░░░░  6/10  3/5 recommended MCPs active
  Memory Depth    ████░░░░░░  4/10  8 files (target: 20+)
  Custom Skills   ██░░░░░░░░  2/10  1/5 suggested skills created
  Agent Utilization ████████░░  10/10  Agents available

  Top improvement: Add /ork:memory remember patterns → +1.5 points
```

## Memory Integration

Store the score for tracking over time:

```python
# Writes need the user's yes: ask first, write only on yes
AskUserQuestion(questions=[{"question": "Save the readiness score as a memory file?", "header": "Memory", "multiSelect": False,
  "options": [{"label": "Save", "description": "Write one memory file plus its MEMORY.md line"}, {"label": "Skip", "description": "Keep nothing"}]}])
# On Save only:
Bash(command='node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" remember --type project --name "setup score 2026-02-26" --description "OrchestKit setup score 6.3/10 on 2026-02-26. Stack: Python + React + Next.js. Gap: memory depth (8/20 files), custom skills (0/3)"')
```

## Improvement Plan Template

Generate prioritized, **runnable** recommendations in 3 tiers:

- **P0 (do now)**: Seed memory files with `/ork:memory remember` patterns
- **P1 (this week)**: Configure recommended MCPs, create custom skills for repeated patterns
- **P2 (ongoing)**: Rescan with `/ork:setup --rescan` in 2 weeks

Save the plan with `/ork:memory remember`.
