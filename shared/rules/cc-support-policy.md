---
title: "CC Support Window Policy"
impact: HIGH
impactDescription: "Defines which Claude Code versions OrchestKit officially supports — drives floor bumps and CI matrix"
tags: [policy, claude-code, versioning, support-window]
---

# Claude Code Support Window Policy

## Rule

OrchestKit supports the **latest Claude Code patch plus the previous three patch numbers**.

If `latest = 2.1.126`, then:

| Version  | Status |
|----------|--------|
| 2.1.126  | latest (fully supported, all features adopted) |
| 2.1.125  | supported |
| 2.1.124  | supported |
| 2.1.123  | **floor** (minimum required, latest minus 3) |
| 2.1.122  | dropped — not tested, not supported |
| ≤ 2.1.121 | dropped |

## Unpublished versions

The window is counted in **patch numbers**, not in published releases.
`cc-support-window-bump.yml` takes the latest patch and subtracts 3 (`latest 2.1.339`
gives floor `2.1.336`, `drop_after` `2.1.335`). A number that never reached npm (for
example 2.1.338, which sits between 2.1.337 and 2.1.339) still takes a slot, so the
window can cover fewer than four published versions.

Only a version someone installs has to exist on npm: the floor, and every CI install
pin. If the subtraction lands on a number npm does not list, that number cannot be the
floor or a pin. The workflow selects the lowest published patch between the
calculated floor and latest, inclusive. It fails if npm lookup fails or no such
patch exists. `drop_after` stays at latest minus four, even across a gap.

## When this triggers

When the version matrix or support declaration changes on main,
`cc-support-window-bump.yml` checks the published window against
`shared/cc-support.json` and opens a PR if the floor or latest changes.

## What the auto-bump PR does

1. Updates `latest`, `latest_known`, `supported_floor` and `drop_after`.
2. Runs `scripts/stamp-cc-support.mjs` to update the matrix and documentation.
3. Runs the full build to refresh generated files, excluding hook bundles.

Reviewers still need to update floor pins in CI, the literal matrix test and
any manual documentation, and file a migration issue if needed.

## Why this policy

- **Latest + 3** is wide enough to absorb a typical 2-week release cadence without forcing users to upgrade weekly, and narrow enough that we never test against >5 versions.
- A formal policy stops floor-bump debate ("is 2.1.122 too aggressive?") — the math is the answer.
- Auto-bump on matrix change keeps the floor honest: if we adopt a feature gated at 2.1.130, the matrix entry forces the bump conversation that same day.

## Adoption is subtraction

When the cc-watch pipeline processes a release, "adopt the new features" is only half
the job. Each new or changed **native** mechanism must be checked against ork's own
mechanisms with one question:

> **What does this CC release let us delete?**

If a native mechanism now does what an ork hook/skill/script was doing, the adoption is
to **retire or thin** that ork code — not to layer more on top. A release processed
without running this subtraction pass is processed incompletely. The governing rule,
the drift taxonomy, and the live drift register live in `shared/rules/cc-native-first.md`.

## Manual override

A maintainer may pin the floor below policy by editing `shared/cc-support.json` directly with a `manual_override` block:

```json
{
  "supported_floor": "2.1.118",
  "manual_override": {
    "reason": "Support enterprise customer X stuck on 2.1.118 until Q3",
    "expires": "2026-09-01"
  }
}
```

The auto-bump workflow respects an unexpired override and opens an info-only PR instead of forcing the bump. After `expires`, normal policy resumes.

## Reference

- Issue: #1488
- Predecessor: M128's manual floor bump from 2.1.118 → 2.1.122 (PR #1585)
- Stamper script: `scripts/stamp-cc-support.mjs`
- Workflow: `.github/workflows/cc-support-window-bump.yml`
- Companion rule: `shared/rules/cc-native-first.md` (don't drift — adopt subtractively)
