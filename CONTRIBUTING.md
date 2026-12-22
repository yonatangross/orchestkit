# Contributing to OrchestKit Plugin

Welcome to the OrchestKit plugin for Claude Code! We're excited that you're interested in contributing. This plugin extends Claude Code with specialized skills, agents, and hooks for AI-native development workflows.

## How to Contribute

### Where to start

If you want to contribute but do not have something specific in mind, these two
labels are the front door:

- **[`good first issue`](https://github.com/yonatangross/orchestkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)**
  Self-contained, and the root cause is already identified in the issue itself.
  You should not need deep familiarity with the repo to land one.
- **[`help wanted`](https://github.com/yonatangross/orchestkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22)**
  Real work we would genuinely welcome help on, but it needs some judgement
  calls or extra tooling, so it is a better second contribution than a first.

Small fixes are welcome on their own merits and do not need an issue first. A
corrected path in the docs is a real contribution; PR #3248 was exactly that.

Comment on the issue before you start if you want to avoid duplicate work. If an
issue looks stale or the description no longer matches the code, say so. That is
useful signal in itself.

### Getting Started

1. **Fork the repository** on GitHub
2. **Clone your fork** locally:
   ```bash
   git clone https://github.com/YOUR_USERNAME/orchestkit.git
   cd orchestkit
   ```
3. **Create a feature branch**:
   ```bash
   git checkout -b feature/your-feature-name
   # or for issues:
   git checkout -b issue/123-description
   ```
4. **Make your changes** following the guidelines below
5. **Test your changes** thoroughly
6. **Submit a Pull Request** to the `main` branch

### Docs-site setup

The docs site installs with [Bun](https://bun.sh) 1.4.5 from `docs/site/bun.lock`.
From the repository root, install its dependencies with:

```bash
ORK_DOCS_LOCAL=1 npm run setup --prefix docs/site
```

No token is required for local development. The flag lets a local install
use the analytics stub if GitHub Packages returns 401 for the private
analytics download. GitHub Actions and Vercel preview and development builds
also allow this fallback. Production and unidentified builds refuse it.
The installer preserves `package.json` and `bun.lock`. With registry access
it installs the real package. Then run `npm run dev --prefix docs/site`.

### Your first pull request

For a small first change, add a documentation scope example to the commit
reference. Starting in your cloned fork, create a branch and install dependencies
with [Bun](https://bun.sh) 1.4.5 (Bun only installs; the scripts still run on node
through `npm run`):

```bash
git checkout -b docs/commit-scope-example
bun install
```

Find the source file, even if you first saw the reference under `plugins/`:

```bash
git ls-files 'src/*' | grep 'commit/references/conventional-commits.md'
# src/skills/commit/references/conventional-commits.md
```

Open that `src/` file in your editor. Under **Scope Examples**, add this line:

```markdown
- `docs(commit): clarify scope examples`
```

Regenerate the plugin mirror, review the diff, and stage both copies:

```bash
npm run build
npm run build # Confirm the build has settled, as described below.
git diff
git add src/skills/commit/references/conventional-commits.md \
  plugins/ork/skills/commit/references/conventional-commits.md
git status --short
```

For this change, the status should show both files staged (`M` in the first
column), with no unstaged changes:

```text
M  plugins/ork/skills/commit/references/conventional-commits.md
M  src/skills/commit/references/conventional-commits.md
```

Run the checks, then commit with a conventional-commit title under 72 characters,
push to your fork, and open a PR to `main` using the GitHub CLI:

```bash
npm test
npm run test:security
git commit -m "docs(commit): add a scope example"
git push -u origin docs/commit-scope-example
gh pr create --repo yonatangross/orchestkit --base main --web
```

In the PR form, describe the change and checks you ran. If it resolves an issue,
include `Closes #NNN` with the real issue number.

Four common traps:

- **Editing `plugins/` instead of `src/`:** `plugins/` is generated; the next
  build overwrites hand edits. Edit the source and commit its regenerated mirror.
- **Skipping `npm run build`:** CI checks that source and generated output agree.
  Rebuild before staging, even for a one-line source documentation change.
- **A commit title over 72 characters:** the local `commit-msg` hook rejects it
  before the commit completes. Keep the title short and put details in the body.
- **Installing through a worktree symlink.** Where `node_modules` is a symlink,
  `npm ci` empties the shared tree and `bun install` writes into it. A hook denies
  `npm ci`, and denies `bun install`, `add`, `remove` and `update` when the command
  is plain enough to read for certain. Other forms, such as
  `cd "$DIR" && bun install`, run without a warning. In the worktree root and in
  `src/hooks`, check `test -L node_modules` first. If it is a symlink, run
  `unlink node_modules`. Then run `bun install` in each directory before building.

### If you are contributing from a fork

Your CI will not start on its own. Every required check will sit at
`action_required` / "Waiting for approval" until a maintainer approves the
workflow run. This is a GitHub default for first-time contributors, not
something you did wrong, and it is not a failing build.

What this looks like on your PR:

- The merge box says **blocked**, but no check is red
- Every workflow shows as queued or awaiting approval, with none of them started

There is nothing to fix on your end. Ping the PR if it has been sitting for a
while and nobody has approved the run yet.

Once approved, the required **standards gate** check judges a fork PR exactly
like a branch PR: it reads your branch as data (nothing on it is executed)
against the rules and baseline on `main`. If it fails, reproduce the verdict
locally before pushing again. Check out `main` and your branch side by side,
then run:

```bash
bash scripts/standards-gate-verdict.sh \
  --trusted <path-to-main> --base <path-to-main> --head <path-to-your-branch>
```

### Branch Naming Convention

- `feature/` - New features or enhancements
- `fix/` - Bug fixes
- `docs/` - Documentation updates

### Issue close-out (`Closes #N`)

If your PR ships work for a tracked issue, include `Closes #NNN` in the
PR body so GitHub auto-closes the issue on merge. **We never run
`gh issue close` manually** — issues should only close when the work
that resolves them lands on `main` via CI. The `.github/PULL_REQUEST_TEMPLATE.md`
includes a placeholder; replace `Closes #` with the issue number(s) when
opening the PR.

If the work spans multiple issues, list each on its own `Closes #` line
or use `Closes #1, #2, #3` on a single line — both forms are recognized.

This convention prevents the "open issues that are silently done" drift
class documented in #1554.

## Strict main: required checks and serial merges

`main` is protected with strict status checks. All 18 required contexts must be
green at the PR's exact head, and that head must contain the current `main`. A
PR whose base moved reads BEHIND and cannot merge until it is updated.

Merges are therefore serial. After every merge to `main`, every other open PR
goes BEHIND. Update one PR, wait for its checks, merge it, then update the next.

Update by merging `main` into the branch with GitHub's update-branch button or
`git merge origin/main`, not by rebasing, so reviewed commits keep their IDs.

Lab data no longer conflicts (#4185): `docs/site/lib/generated/lab-data.ts` is
not committed. It is regenerated at build, dev and test time from the
fragments under `docs/site/lab-manifest/<slug>.json`, so a rebase never
touches it. Commit the fragment and the `public/lab/` copy; never commit the
aggregate by hand, and run `node docs/site/scripts/lab-manifest.mjs` (or any
docs/site npm build/dev/test script) if `--check` calls it absent or stale.

Build twice before pushing. One `npm run build` is not a fixed point for stamped
counts. Issue GH-4116 fixed the search index order; confirm a second build and
an empty `git status` before pushing.

Reviews are tied to a head. A review at an older head still counts only if the
PR's own files are byte-identical at the new head because the update merge
touched none of them. Otherwise, ask for a fresh read.

Secret-shaped strings in reviews and comments: when a review, verdict or issue
comment quotes the input of a redaction probe, write a placeholder such as
`mongodb+srv://<user>:<pw>@<host>/` or `ASIA<16 chars>`, never the literal
value. GitHub secret scanning reads PR and issue comments, and
`.github/secret_scanning.yml` only exempts files under
`src/hooks/src/__tests__/`, so a quoted fixture raises a public alert.

Workflow files under `.github/workflows` and `plugin.json` files are merged by
the maintainer only.

## Project Structure

OrchestKit uses a **build system** to assemble modular plugins from source files.

### Source Files (Edit These)

```
src/
├── skills/               # <!--ork:skills-->35<!--/ork--> skills (flat SKILL.md structure, CC 2.1.59+)
│   └── <skill-name>/
│       ├── SKILL.md           # Required: Patterns and best practices
│       ├── references/        # Optional: Specific implementations
│       ├── scripts/           # Optional: Executable code and generators
│       ├── assets/            # Optional: Templates and copyable files
│       └── checklists/        # Optional: Implementation checklists
├── agents/               # <!--ork:agents-->30<!--/ork--> specialized AI personas
└── hooks/                # <!--ork:hooks-->8<!--/ork--> TypeScript hooks in 2 split bundles

manifests/                # Plugin definition
└── ork.json              # Single plugin (<!--ork:skills-->35<!--/ork--> skills, <!--ork:agents-->30<!--/ork--> agents, <!--ork:hooks-->8<!--/ork--> hooks)
```

The hook count comes from `bin/count-hooks.sh`: <!--ork:hooks-global-->8<!--/ork--> entries in `src/hooks/hooks.json` plus <!--ork:hooks-skill-->0<!--/ork--> `type: command` or `type: http` handlers in skill frontmatter, <!--ork:hooks-->8<!--/ork--> in total. Write any count in docs as a marker, so `scripts/stamp-counts.sh` keeps it current.

### Generated Files (Do Not Edit, But Do Commit)

These are build output. Never edit them by hand: `npm run build` overwrites
them from `src/`. They **are** tracked in git, so commit the regenerated diff
along with the `src/` change that caused it.

One exception (#3578): the hook bundles `src/hooks/dist/` and
`plugins/ork-guards/hooks/dist/` are **release-owned**. Build them locally (tests read
them) but never commit them from a feature branch: a bundle is a whole-file
rewrite, so two PRs touching any two hooks conflicted on the same four files,
and a conflicting PR gets no CI at all. The release-please branch rebuilds
them, and CI fails a feature PR that changes them.

```
plugins/                  # Generated by build script
└── ork/                  # Single plugin

.claude-plugin/
└── marketplace.json      # Generated marketplace manifest

docs/site/lib/generated/  # Docs-site codegen (skills, changelog, skill graph)
```

### Convention Anchor Directories (small, but load-bearing)

A few top-level directories hold only a handful of files but are **not
clutter** — each is a path that a skill or CI hardcodes. Do not move or delete
them without updating the referencing code. Each has its own `README.md`.

```
spec/          # Hook-event contract. hook-events.spec.yml is globbed by 4 CI
               # workflows + consumed by packages/hook-contract{,-py}.
vendor/        # Vendored 3rd-party data. sync-vercel-skills.sh reads
               # vercel-skills/mapping.json.
design/        # Design references (ascii-design-system.md, og-card, plugin-icon).
```

### Build System

When you modify source files in `src/` or `manifests/`, **you MUST run the build script** to regenerate `plugins/`:

```bash
npm run build
# OR
bash scripts/build-plugins.sh
```

**What the build script does:**
1. Reads plugin definitions from `manifests/*.json`
2. Copies skills, agents, hooks from `src/` to `plugins/<plugin-name>/`
3. Creates `.claude-plugin/plugin.json` for each plugin
4. Generates `.claude-plugin/marketplace.json` with all plugins

**Critical Rules:**
- **ALWAYS edit files in `src/` or `manifests/`**, NEVER in `plugins/`
- **ALWAYS run `npm run build`** after making changes
- The `plugins/` directory is **generated** but **is tracked in git**. Stage the
  regenerated output together with your `src/` change, except the hook bundles
  under `hooks/dist/` (release-owned, see above)
- CI rebuilds from `src/` and fails the `Build` check if the committed output
  differs. It does not build for you, so an edit made only in `plugins/` fails
  that check and is reverted by the next build

**Development Workflow:**
1. Edit source: `src/skills/`, `src/agents/`, or `manifests/`
2. Build: `npm run build`
3. Test: `/plugin marketplace add file://$(pwd)` then `/plugin install ork@orchestkit`
4. Verify: `/ork:doctor`
5. Commit: your `src/` or `manifests/` change **and** the regenerated build
   output (`plugins/`, `docs/site/lib/generated/`, `README.md`). The `Build`
   check compares a fresh build against what you committed

## Adding skills, agents, upstream references and hooks

Each of these has its own checklist in [.github/contributing/adding-components.md](.github/contributing/adding-components.md). The rules a PR is judged on, in short:

- **Skill**: create `src/skills/<name>/SKILL.md` (never the `skills/` symlink) with frontmatter, keep the body under 500 lines, add it to `manifests/ork.json`, run `npm run build`. Full standard: `src/skills/CONTRIBUTING-SKILLS.md`.
- **Agent**: create `src/agents/<name>.md` with the frontmatter `tests/agents/test-agent-frontmatter.sh` checks, add it to the manifest, rebuild. Agents with task tools need the Task Management section.
- **Hook**: write the handler in `src/hooks/src/<category>/`, register it in BOTH `src/hooks/hooks.json` and the entries map `src/hooks/src/entries/<event>.ts`, then rebuild and run `bin/validate-counts.sh`.
- **Vendored upstream skill**: follow the Option E steps in the same file.


## Security Guidelines

### Required Practices

- Always use `set -euo pipefail`
- Quote all variables: `"${var}"`
- Validate file paths before operations
- Use `jq --arg` for JSON variable interpolation

### Prohibited Patterns

- **No `eval`** - Never use dynamic execution
- **No network calls** in hooks
- **No secrets** in skill files
- **No `--no-verify`** on git commands

## Versioning

**Do not manually run `./bin/bump-version.sh` on branches prefixed with `feat/`, `fix/`, `perf/`, `refactor/`, `docs/`, `chore/`, `ci/`, `build/`, `style/`, or `test/`.** Release-please (`"release-type": "simple"`) owns version decisions on these branches — it computes the next version from conventional-commit types since the last tag and opens a `chore(main): release X.Y.Z` PR automatically.

Manual bumps on these branches create **ghost versions** (see #1457): you bump to 7.62.0, release-please picks 7.63.0, v7.62.0 never gets tagged.

Hotfix branches with bare names (e.g. `hotfix-auth-bug`) still trigger the pre-push version check — those are for legitimate manual version control, typically cherry-picks or out-of-band releases.

If you need to override release-please's computed next version, use release-please's own [release-as footer](https://github.com/googleapis/release-please?tab=readme-ov-file#how-do-i-change-the-version-number) in the commit message.

### Do not hand-edit release-please's governed files

The same "release-please owns version decisions" rule applies to any **manual edit** of the files release-please tracks — not just running `bump-version.sh`. The governed list lives in `.release-please-config.json` under `extra-files`, plus the manifest, `version.txt`, and `CHANGELOG.md`.

Hand-editing those files in a feature PR (e.g. an inner `chore: bump to vX.Y.Z` commit inside a squash) desyncs release-please's state machine: it can no longer find a tag matching the new manifest version, falls back to the bootstrap-sha, re-scans all history, and re-applies any `feat!:` or `BREAKING CHANGE:` it finds. The result is a wildly wrong major bump (see PR #1946 incident: a manual 8.0.0 → 8.1.0 in a feature PR caused the next release-please run to propose 9.0.0).

CI enforces this via `.github/workflows/release-please-guard.yml` — non-bot PRs touching governed files fail the guard check. For legitimate exceptions (drift fixes like #1947, schema changes to a governed file), apply the `release-please-override` label and the guard will skip.

### Release Cadence

`main` is the only long-lived branch. Releases go out on a weekly train:

1. **Sundays 06:00 UTC**, `weekly-release.yml` opens or refreshes the `chore(main): release X.Y.Z` PR (version bump and changelog). Nothing to release means no PR.
2. **Hotfix**: run `gh workflow run weekly-release.yml -f hotfix_reason="..."` to get the release PR now.
3. **Pushes to `main`** only tag a release PR that was just merged. They never open one or move its head. A release PR is a cut: if `main` has moved and you want those commits in it, run the hotfix dispatch to regenerate it. `release-please.yml` can heal an open release PR when dispatched, which adds commits and voids an approval.

Only `weekly-release.yml` can open a release PR. Policy: only the maintainer approves it and only the maintainer merges it, by hand. No other person, bot, lane or watchdog merges it or arms auto-merge on it.

The only enforcement is GitHub's code-owner review on the release files, set up in [docs/release-approval-settings.md](docs/release-approval-settings.md). **Until those settings are applied, nothing enforces it.** No workflow does, and no setting limits who presses merge after the approval. Merging is what ships a version.

The release PR, the nightly run and PRs that touch their inputs carry the heavy gates: the full-suite warnings ratchet, the dependency audit and hook coverage (`scripts/ci/heavy-scope.sh`). Secret scanning runs on every PR.

## Testing

### Run All Tests

```bash
npm test
# OR
./tests/run-all-tests.sh
```

### Individual Test Suites

On macOS, install Gitleaks with `brew install gitleaks` before running the security tests.

```bash
# Security tests (MUST pass)
npm run test:security
# OR
./tests/security/run-security-tests.sh

# Skill structure validation
npm run test:skills
# OR
./tests/skills/structure/test-skill-md.sh

# Agent validation
npm run test:agents
# OR
./tests/agents/test-agent-frontmatter.sh

# Other tests
./tests/unit/test-shell-syntax.sh       # Shell syntax
./tests/schemas/test-plugin-schema.sh   # Plugin schema
./tests/schemas/test-marketplace-schema.sh  # Marketplace schema
./bin/validate-counts.sh                # Component counts
```

### Before Submitting

- [ ] New skills have `SKILL.md` with valid frontmatter
- [ ] All tests pass locally
- [ ] Hook scripts output valid JSON
- [ ] No security violations
- [ ] CHANGELOG.md updated

## CC version bump audit

Bumping the minimum Claude Code version is a code deletion opportunity. Run the checklist in [.github/contributing/cc-version-bump-audit.md](.github/contributing/cc-version-bump-audit.md) before tagging, and report lines deleted versus added in the release PR.

3. Open an issue for bug reports or feature requests

Thank you for contributing to OrchestKit!
