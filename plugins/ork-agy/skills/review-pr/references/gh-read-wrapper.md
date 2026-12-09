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
Every word is plain (letters, digits, `- _ . / : , @`), flags are long-form only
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

## Known limit

The gate reads command text. A model set on getting around it is stopped by the
missing credential, not by the text: the wrapper is the only place a gh start
has no login. The skill's own scripts that start gh (`resolve-target.sh`,
`collect-rules.mjs`) use the same wrapper environment. The `--standards` read of the
default-branch rules from GitHub needs `ORK_REVIEW_READ_TOKEN` too: without it the
standards pass is skipped with a one-line note and gh never starts.

## Test

`tests/skills/test-review-pr-gh-read.sh` starts a fake gh that records its
environment. A direct start under the ambient environment sees the credential
(the control); through the wrapper it sees the read token alone and an empty
config dir. Write verbs and unsafe flags never start gh, and `SKILL.md` and
`resolve-target.sh` are checked to reach the wrapper.
