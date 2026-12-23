# Stability contract

Starting with 13.0, `ork` and `ork-codex` register no hooks. The separate
`ork-guards` package owns the guard options and decisions. Adding a default
hook to either base plugin or removing a guard option requires a major release.
See [the migration guide](docs/migrating-to-13.md).


What OrchestKit promises about versions, and what it does not.

OrchestKit follows [Semantic Versioning](https://semver.org). The version number is
`MAJOR.MINOR.PATCH` and is owned end to end by release-please, driven by
[Conventional Commits](https://www.conventionalcommits.org). No one hand-edits a version.

## What counts as breaking

A change is MAJOR if a user on the previous version can be worse off after updating without
changing anything themselves.

| Change | Bump | Why |
|---|---|---|
| Removing or renaming a user-invocable skill (`/ork:<name>`) | MAJOR | Muscle memory and scripts break. |
| Removing an agent, or removing a tool from an agent's grants | MAJOR | Delegation that worked stops working. |
| Deleting a subsystem (v8.0.0 removed `monitors/`) | MAJOR | No replacement in the same release. |
| Changing what a model alias resolves to | MAJOR | Silently changes which model runs and what it costs. |
| Changing a hook from advisory to blocking | MAJOR | Previously-allowed work starts getting denied. |
| Raising the Claude Code support floor | MINOR | The one exception: it needs a newer Claude Code. See below. |
| Adding a skill, agent, hook, or rule | MINOR | Additive. |
| Adopting a new CC feature without moving the floor | MINOR | Additive. |
| Bug fix, doc change, dependency bump, telemetry | PATCH | No surface change. |

## The Claude Code support floor

A higher support floor ships in a **minor** release. This is a deliberate exception to the rule
above: if your Claude Code is older than the new floor, you lose support until you update it.

The floor follows Claude Code, which ships often, so it rises often. A major version for every
raise would hide the changes that break your own work. Instead, the release notes name the new
minimum version.

The floor lives in `shared/cc-support.json` (`supported_floor`) and is stamped into every
derived declaration by `scripts/stamp-cc-support.mjs`, including every skill's `compatibility:`
line. `tests/manifests/test-cc-version-floor.sh` fails when one of them drifts. Nothing warns you
at the start of a session, so check the release notes or run `claude --version`.

For maintainers: land a floor raise as `feat(cc): raise the Claude Code support floor to <version>`,
also when the automatic pull request suggests a `chore(cc):` title. That gives the minor bump and
lists the new minimum under Features, the first section of the release notes.

This rule applies from 12.2.0. Until then this page promised a major version for every raise, and
some raises shipped as minors anyway, most recently in 12.1.0.

Advancing `latest_known` **without** moving the floor needs no version of its own. It only widens
the range of releases whose features have been triaged, and it is how most CC adoption cycles land.

## Support window

`shared/cc-support.json` is the single source of truth. Read it rather than inferring from a
version number.

- `supported_floor` is the minimum Claude Code version OrchestKit is tested against.
- `latest_known` is the newest CC release whose changelog has been triaged for adoption. It can
  be ahead of the floor.
- `policy` describes the steady-state window. A `manual_override` block can deliberately pin the
  floor tighter than the policy, with a reason and an expiry; when it expires,
  `.github/workflows/cc-support-window-bump.yml` resumes the policy.

Running below the floor is not blocked. Hooks and skills may no-op or error, and that is not
treated as a bug.

## What is not covered

These carry no stability promise and can change in any release:

- Internal hook module paths under `src/hooks/src/`, and anything in `plugins/` (generated).
- Telemetry file locations, schemas, and contents under `.claude/state/`.
- The wording of any hook's advisory output.
- Skill `references/` and `rules/` file layout. The skill's own name and trigger are covered; how
  it splits its supporting files is not.
- Anything documented as experimental in the skill or agent body.

## Channels

`alpha`, `beta`, and `stable` marketplace channels exist (since v7.0.0). `stable` is the default.
Breaking changes land on `stable` only in a MAJOR release.

## Checking compatibility

```bash
claude --version                      # your Claude Code
jq -r .supported_floor shared/cc-support.json   # the floor this checkout requires
claude plugin details ork             # installed component counts and per-session token cost
```
