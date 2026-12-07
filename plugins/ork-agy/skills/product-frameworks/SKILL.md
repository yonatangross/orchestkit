---
name: product-frameworks
license: MIT
compatibility: "Claude Code 2.1.332+."
description: "Product management frameworks: business cases, market analysis, go/no-go strategy, prioritization, OKRs/KPIs, personas, PRDs, user research. Use when building ROI projections, competitive analysis, RICE scoring, OKR trees, personas, PRDs or usability tests."
user-invocable: false
disable-model-invocation: true
metadata:
  owner-agent: "product-strategist"
  category: document-asset-creation
  version: "2.0.0"
  author: "OrchestKit"
  complexity: "medium"
  tags: "product, strategy, business-case, market-analysis, prioritization, okr, kpi, persona, requirements, user-research, rice, prd"
allowed-tools: "Read Glob Grep WebFetch WebSearch"
---

# Product Frameworks

Comprehensive product management frameworks covering business analysis, market intelligence, strategy, prioritization, metrics, personas, requirements, and user research. Each category has individual rule files in `rules/` loaded on-demand.

## Quick Reference

| Category | Rules | Impact | When to Use |
|----------|-------|--------|-------------|
| [Business & Market](#business--market) | 4 | HIGH | ROI/NPV/IRR calculations, TCO analysis, TAM/SAM/SOM sizing, competitive landscape |
| [Strategy & Prioritization](#strategy--prioritization) | 5 | HIGH | Value proposition canvas, go/no-go gates, RICE scoring, WSJF ranking, opportunity cost |
| [Metrics & OKRs](#metrics--okrs) | 5 | HIGH | OKR writing, KPI trees, leading/lagging indicators, instrumentation, experiment design |
| [Research & Requirements](#research--requirements) | 4 | HIGH | User personas, journey maps, interview guides, PRDs |

**Total: 18 rules across 4 categories**

## Quick Start

```markdown
## ROI Quick Calculation
ROI = (Net Benefits - Total Costs) / Total Costs x 100%

## RICE Prioritization
RICE Score = (Reach x Impact x Confidence) / Effort

## OKR Structure
Objective: Qualitative, inspiring goal
  KR1: Quantitative measure (from X to Y)
  KR2: Quantitative measure (from X to Y)

## User Story Format
As a [persona], I want [goal], so that [benefit].
```

## Business & Market

Financial analysis and market intelligence frameworks for investment decisions.

- **`business-roi`** -- ROI, NPV, IRR, payback period calculations with Python examples
- **`business-cost-benefit`** -- TCO analysis, build vs buy comparison, sensitivity analysis
- **`market-tam-sam-som`** -- TAM/SAM/SOM market sizing with top-down and bottom-up methods
- **`market-competitive`** -- Porter's Five Forces, SWOT, competitive landscape mapping

## Strategy & Prioritization

Strategic decision frameworks and quantitative prioritization methods.

- **`strategy-value-prop`** -- Value Proposition Canvas, JTBD framework, fit assessment
- **`strategy-go-no-go`** -- Stage gate criteria, scoring template, decision thresholds
- **`prioritize-rice`** -- RICE scoring with reach, impact, confidence, effort scales
- **`prioritize-wsjf`** -- WSJF cost of delay, time criticality, MoSCoW method
- **`prioritize-opportunity-cost`** -- Opportunity cost matrix, cost of delay analysis, trade-off flagging

## Metrics & OKRs

Goal-setting and measurement frameworks for metrics-driven teams.

- **`metrics-okr`** -- OKR structure, writing objectives and key results, examples
- **`metrics-kpi-trees`** -- Revenue and product health KPI trees, North Star metric
- **`metrics-leading-lagging`** -- Leading vs lagging indicators, balanced dashboards
- **`metrics-instrumentation`** -- Metric definition template, event naming, alerting
- **`metrics-experiment-design`** -- Experiment design, guardrail metrics, staged rollout plans

## Research & Requirements

User research methods and requirements documentation patterns.

- **`research-personas`** -- User persona template, empathy maps, persona examples
- **`research-journey-mapping`** -- Customer journey maps, service blueprints, experience curves
- **`research-user-interviews`** -- Interview guides, usability testing, surveys, card sorting
- **`research-requirements-prd`** -- PRD template, user stories, acceptance criteria, INVEST

## Output Templates

Structured JSON output formats for consistent deliverables. Load: `Read("references/output-templates.md")` for PRD, business case, metrics framework, prioritization report, and research report templates.

## Related Skills

- `ork:business-case`, `ork:market-sizing`, `ork:competitive-analysis`, `ork:prioritization`, `ork:okr-design`, `ork:user-research`, `ork:write-prd` - focused skills for one area each; prefer them when a request fits a single area
- `ork:assess` - Assess project complexity and risks
- `ork:brainstorm` - Generate product ideas and features

**Version:** 2.0.0 (March 2026)
