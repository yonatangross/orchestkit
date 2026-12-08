# Release approval: the repository settings

**Until these settings are applied, nothing enforces who approves or merges a release PR.** No workflow in this repository does it. The policy "only the maintainer merges a release PR" holds by agreement until then.

The control is GitHub's own: a code-owner review on `main`. `.github/CODEOWNERS` names `@yonatangross` alone for `version.txt`, `.release-please-manifest.json`, `CHANGELOG.md`, `.github/` and the three scripts that decide which CI gates run. Every release PR changes the three release files.

Apply only after `.github/CODEOWNERS` from this change is on `main`.

## 1. Turn off auto-merge

Settings > General > Pull Requests: untick **Allow auto-merge**.

This applies to every PR in the repository. Nothing can auto-merge any more, including agent lanes: they merge by hand.

## 2. Require code-owner review on main

Settings > Rules > Rulesets > New branch ruleset, or `POST repos/yonatangross/orchestkit/rulesets`:

```json
{
  "name": "main: release approval",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0,
        "require_code_owner_review": true,
        "dismiss_stale_reviews_on_push": true,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false } }
  ]
}
```

- **No bypass list.** Leave `bypass_actors` empty. Also open Settings > Branches and confirm the classic rule for `main` lets no app, bot or lane bypass pull request requirements, **and that it requires 0 approvals**. If the classic rule requires one or more, every PR needs a review, not only those touching owned paths.
- Zero required approvals plus code-owner review means only PRs touching an owned path need a review.
- Side effects: any PR touching `.github/` (workflow work, Dependabot action bumps) now needs the maintainer's review, and a PR the maintainer authors that touches an owned path cannot be self-approved.

## 3. Bots cannot approve

GitHub checks the **account**, not the person. Any session logged in as `@yonatangross` (a `gh` login, a git credential or a token of that account) can approve a release PR and meet the rule. No lane or agent may hold a token for that account that can write pull requests. A bot or App identity of its own never satisfies the rule.

To stop workflow tokens approving anything at all: Settings > Actions > General, untick **Allow GitHub Actions to create and approve pull requests**. The same box stops `GITHUB_TOKEN` from *creating* PRs, which `cc-support-window-bump.yml`, `labs-version-watch.yml`, `traffic-snapshot.yml` and `claude-release-watch.yml` rely on. Check those before unticking it.

## 4. Live checks, on the first release PR

| # | do | expected |
|---|---|---|
| C1 | look at the unapproved release PR | "Code owner review required", merge blocked |
| C2 | from an agent session, try to approve it | the approval is refused or does not count, still blocked. If it counts, that session holds the maintainer's account: remove the credential first |
| C3 | approve as `@yonatangross` | the review requirement is met |
| C4 | dismiss that approval | blocked again |
| C5 | re-approve, then add a commit that changes the PR's diff (an empty commit proves nothing) | the approval is dismissed, blocked again |
| C6 | try to merge it unapproved with a lane or bot identity | refused, no bypass offered |
| C7 | open a second PR whose head is the release PR's exact commit | it cannot be merged without the maintainer's approval either |

If any of these does not hold, the release PR is not protected: fix the setting before relying on it.

## What these settings do not do

- They do not limit who presses **Merge** after the maintainer has approved. That stays policy: only the maintainer merges a release PR.
- GitHub rules cannot target a head branch such as `release-please--*`. The scoping is by the files in `CODEOWNERS`.
