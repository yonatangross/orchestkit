# gh-read.mjs: review-pr reads GitHub with no write credential (#4677)

`/ork:review-pr` used to run `gh` with the operator's full login. The post gate
(#4675) reads command text, so it stops an over-eager post but not one the text
does not show. This wrapper removes the credential from the reads instead.

## What gh gets

`scripts/gh-read.mjs` starts gh with an environment built from nothing:

| Variable | Value |
|---|---|
| `HOME`, `GH_CONFIG_DIR` | a fresh empty directory, so gh finds no logged-in user |
| `GH_TOKEN` | `ORK_REVIEW_READ_TOKEN` only, a token the user made for reading |
| `GH_HOST` | the caller's value, only when it is a plain host name |
| everything else | not passed (`GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `XDG_CONFIG_HOME`, ...) |

Unsetting `GH_TOKEN` alone is not enough: gh falls back to the login its config
dir names. The empty config dir is what makes these reads fail closed. It does
not hide a login the keychain holds from other gh verbs (`gh auth token`) or from
a git credential helper: those are why the reviewers have no shell (below).

## The read token

Make a fine-grained token with Pull requests: read, Contents: read and Actions:
read on the repo, and export it as `ORK_REVIEW_READ_TOKEN` before the review.
It must be fine-grained and read-only: the variable is in the session environment,
and a classic `repo` token there would be a write credential everything inherits.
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

## Read-only reviewers

The reviewers and refuters the workflows start (`review-fanout.js`, `rule-check.js`)
are all the `ork:review-reader` agent type: tools Read, Grep and Glob, no Bash, no
Agent, no SendMessage, no web or MCP tool. The workflow `agent()` call takes an
`agentType` and no tools option, so the agent definition is the only handle, and
`tests/skills/structure/test-review-pr-reviewers-readonly.mjs` fails if any
`agent()` call has no type or a type with a tool outside that list. The reviewers
read the diff from a file the gated main thread stages:

- `gh-read.mjs pr diff <n> --stage` or `git-read.mjs diff <range> --stage` writes
  the diff to `<CLAUDE_JOB_DIR>/review-input/diff.patch` (dir 0700, file 0600, never
  through a symlink) and prints only the path, which goes to the workflow as
  `diffFile`. `CLAUDE_JOB_DIR` must be an absolute path to an existing directory.
- `allowRuns` is ignored and always false: no reviewer runs anything. A command
  result the review needs (CI status, a scanner) is run in the main thread through
  the gated scripts and passed in (`failingChecks`).

## Known limits

What holds, and what does not:

- Spawned reviewers have no shell, so they have no route to a keychain login, a git
  credential helper, an SSH key or `~/.netrc`. That is the layer for spawned agents.
  The gate does not see their tool calls (agent frontmatter hooks are ignored,
  #3461); the structure test above is what holds their tool list.
- The gate's precondition refuses Bash, Monitor and the spawn tools (Agent, Task,
  Workflow, Skill, SendMessage, TeamCreate) while the session holds a credential it
  can see: the four token variables, or a `hosts.yml` login in the effective gh
  config dir. It does not see a keyring-only login (the default on macOS: `hosts.yml`
  names only the user and the token is in the keychain), a git credential helper,
  SSH keys, `~/.netrc`, or a variable that only the Bash shell's startup files
  export. A hook cannot take a variable out of a running session, so it refuses
  the run instead.
- The skill's own scripts scrub what they start: `resolve-target.sh` starts git
  with the tokens removed and `GH_CONFIG_DIR` at an empty dir, `gh-read.mjs` and
  `collect-rules.mjs` start gh from an empty environment, `git-read.mjs` builds its
  environment from nothing.
- Posting: `post-review.mjs` starts gh bound to the user's login, only after
  `--post`. The launcher records the dir the user had in `ORK_POST_GH_CONFIG_DIR`
  (an absolute plain path) and gh gets exactly that as `GH_CONFIG_DIR`; with nothing
  recorded `GH_CONFIG_DIR` is removed so gh uses its default dir.
- The wrapper and the gate agree on plain words: no `@`, no bare `-`.
- `GH_HOST` for GitHub Enterprise has to be set before the session starts.
- gh is found on absolute `PATH` entries only. An absolute entry can still point
  inside the checkout under review; the check does not cover that.
- Not checked live: a Claude Code session in which a spawned reviewer tries a
  shell, and a real post from a launcher session. #4677 stays open until a live
  check of a spawned reviewer is done.
