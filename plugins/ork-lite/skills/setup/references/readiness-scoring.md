# Readiness Scoring

Computes a composite readiness score (0-10) from 5 dimensions. Divide the weighted sum by 0.8 to normalize the remaining weights. Hook protection is unavailable in ork-lite.

## Dimensions

| Dimension | Weight | Calculation |
|-----------|--------|-------------|
| **Stack Coverage** | 25% | matched_skills / relevant_skills_for_detected_stack |
| **MCP Enhancement** | 15% | installed_mcps / recommended_mcps |
| **Memory Depth** | 15% | memory file count from `/ork:memory status` (target: 20+) |
| **Custom Skills** | 15% | custom_skills_created / suggested_customs |
| **Agent Utilization** | 10% | 1.0 if agents accessible, 0.5 if no MCPs limit capability |

## Score Presentation

Show the five measured scores, the normalized total and the top improvement. Do not count or report active hooks.

## Memory Integration

Store the score for tracking over time:

```python
# Writes need the user's yes: ask first, write only on yes
AskUserQuestion(questions=[{"question": "Save the readiness score as a memory file?", "header": "Memory", "multiSelect": False,
  "options": [{"label": "Save", "description": "Write one memory file plus its MEMORY.md line"}, {"label": "Skip", "description": "Keep nothing"}]}])
# On Save only:
Bash(command='node "${CLAUDE_PLUGIN_ROOT}/skills/memory/scripts/native-memory.mjs" remember --type project --name "setup score 2026-02-26" --description "OrchestKit setup score 7.2/10 on 2026-02-26. Stack: Python + React + Next.js. Gap: memory depth (8/20 files), custom skills (0/3)"')
```

## Improvement Plan Template

Generate prioritized, **runnable** recommendations in 3 tiers:

- **P0 (do now)**: Seed memory files with `/ork:memory remember` patterns
- **P1 (this week)**: Configure recommended MCPs, create custom skills for repeated patterns
- **P2 (ongoing)**: Rescan with `/ork:setup --rescan` in 2 weeks

Save the plan with `/ork:memory remember`.
