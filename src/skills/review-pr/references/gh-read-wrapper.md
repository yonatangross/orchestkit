# gh-read.mjs: review-pr reads GitHub with no write credential (#4677)

`/ork:review-pr` used to run `gh` with the operator's full login. The post gate
(#4675) reads command text, so it stops an over-eager post but not one the text
does not show. This wrapper removes the credential from the reads instead.

## What gh gets

`scripts/gh-read.mjs` starts gh with an environment built from nothing:

| Variable | Value |
|---|---|
| `HOME`, `GH_CONFIG_DIR` | a fresh empty directory, so gh finds no logged-in user and no keyring entry |
| `GH_TOKEN` | `ORK_REVIEW_READ_TOKEN` only, a token the user made for reading |
| `GH_HOST` | the caller's value, only when it is a plain host name |
| everything else | not passed (`GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `XDG_CONFIG_HOME`, ...) |

Unsetting `GH_TOKEN` alone is not enough: gh falls back to the keyring entry its
config names. The empty config dir is what makes the read fail closed.

## The read token

Make a fine-grained token with Pull requests: read, Contents: read and Actions:
read on the repo, and export it as `ORK_REVIEW_READ_TOKEN` before the review.
Without it the wrapper refuses and says so. The review can still run on a range
with `git-read.mjs diff base...head`, which needs no gh login at all.

## Reads on the list

`pr view|diff|checks|list`, `run view|list`, `issue view|list`, `repo view`.
Every word is plain (letters, digits, `- _ . / : ,`), flags are long-form only
with the value as the next word, and a flag not on the verb's list is refused.
`gh api` is not on the list. There is no `--watch`: poll the read instead.

## Posting

The ambient login is used by one script, `post-review.mjs`, and only with
`--post` typed by the user. Nothing else in the skill starts gh with it.

## The gate

`skill/review-post-gate` denies every raw `gh` call while the skill runs, reads
included, because a raw call would run with the ambient login. It allows a
GitHub read only as one plain call to the plugin's own `gh-read.mjs`: the exact
path under `CLAUDE_PLUGIN_ROOT`, plain words, a verb pair and flags from the
same lists as the wrapper. The gate keeps its own copy of the lists
(`GH_READ_FLAGS`, `GH_READ_TARGETS`); a vitest case compares them with the
wrapper's `VERBS`, so a verb added to one side fails until the other follows.

## The clean launcher

`scripts/review-clean.sh [claude arguments]` starts Claude Code for a review with
no gh credential: `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and
`GITHUB_ENTERPRISE_TOKEN` removed, `GH_CONFIG_DIR` at a fresh empty directory
(removed again when claude exits), `HOME` kept so `post-review.mjs` still finds
the user's login for a post, and `ORK_REVIEW_READ_TOKEN` set. The gate's refusal
names this script.

The read token comes from `ORK_REVIEW_READ_TOKEN`, or from an `op://` reference in
`ORK_REVIEW_READ_TOKEN_REF` read by the helper in `ORK_OP_READ` (called as
`helper REF`, printing the token) or by `op read REF`. No token, an unreadable
reference or an empty answer refuses (exit 2) and claude never starts. The token
goes only into claude's environment: never an argument, never a file, never
printed. The reference and helper names are not passed on.

The token is made by the operator: a fine-grained personal access token for this
repository only, read-only Contents and Pull requests (Actions and Checks read as
well for the CI reads), with an expiry of 30 days or less and a rotation date. Which
fine-grained permissions `gh pr checks` and `gh run view` need is not verified here.
`claude` is found on absolute `PATH` entries only.

## Known limits

The credential layer is a precondition, not a strip. A hook cannot take a
variable out of a running session, so the gate refuses the run while the session
holds a credential: Bash, Monitor and the spawn tools (Agent, Task, Workflow)
are denied with the one-line launch that starts a clean session. A review that
starts therefore has no credential for any reviewer it spawns to inherit.

- The gate reads the environment of the hook process (Claude Code's own). A
  variable that only the Bash tool's shell startup files export is not seen by
  it. The skill's own scripts still scrub: `resolve-target.sh` starts git with no
  gh variables, `gh-read.mjs` and `collect-rules.mjs` start gh from an empty
  environment, and `git-read.mjs` builds its environment from nothing.
- The Bash calls of a spawned agent are not seen by the gate (agent frontmatter
  hooks are ignored, #3461). For them the missing credential is the only layer.
- Not checked live: a Claude Code session in which a Workflow-spawned agent runs
  a raw `gh` call. The claim rests on the environment the agent inherits.
- The wrapper and the gate agree on plain words: no `@`, no bare `-`.
- `GH_HOST` for GitHub Enterprise has to be set before the session starts.
- Posting: `post-review.mjs` starts gh with `GH_CONFIG_DIR` removed so the
  default config dir (the user's login) is used, only after `--post`.
- gh is found on absolute `PATH` entries only, so the checkout under review
  cannot decide which gh runs.
