---
title: Protect CI/CD branches from direct pushes to enforce code review and audit trails
category: cicd
impact: HIGH
impactDescription: "Unprotected branches allow direct pushes to production — bypassing code review, CI checks, and audit trails"
tags: [cicd, git, branch-protection, code-review]
---

## CI/CD: Branch Protection

Configure branch protection rules to enforce code review, passing CI checks, and linear history on critical branches. This prevents untested or unreviewed code from reaching production.

**Incorrect:**
```bash
# Direct push to main — no review, no CI checks
git checkout main
git commit -m "quick fix"
git push origin main

# Force push overwrites history
git push --force origin main
```

```yaml
# CI workflow with no branch restrictions
on:
  push:
    branches: ['*']
```

**Correct:**
```
Branch strategy with protection rules:

main (trunk)   ─────●─────●─────●─────>  release tag, human approved
                    |     |     |
feature/*  ─────────┘─────┘─────┘
                    ^
                    └─ PR required, CI checks, code review
```

**GitHub branch protection settings:**
```
main branch:
  - Require pull request before merging
  - Required approving reviews: match team size (at least 1)
  - Require one fan-in status check that needs every CI job
  - Require branches to be up to date before merging
  - Do not allow force pushes
  - Do not allow deletions
```

**Key rules:**
- `main` is the one long-lived branch: PR + review + passing checks before merge
- Never allow direct commits or force pushes to the trunk
- Feature branches are cut from `main`, stay short, and merge back via PR
- Gate the release, not a second branch: a release PR that a person merges
- A repo that already runs a staging branch protects it with the same rules
- Require branches to be up-to-date before merging to prevent integration gaps
- Enable "Require linear history" to keep the commit graph clean and auditable

Reference: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches for the full ruleset surface.
