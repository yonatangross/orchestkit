# gh-read.mjs: review-pr reads GitHub with no write credential (#4677)

`/ork:review-pr` used to run `gh` with the operator's full login. The post gate
(#4675) reads command text, so it stops an over-eager post but not one the text
does not show. This wrapper removes the credential from the reads instead.

## What gh gets

`scripts/gh-read.mjs` starts gh with an environment built from nothing:

| Variable | Value |
|---|---|
| `HOME`, `GH_CONFIG_DIR` | a fresh empty directory, so gh reads no login from a config dir |
| `GH_TOKEN` or `GH_ENTERPRISE_TOKEN` | Only the read token. The former is used for an unset host, github.com, github.localhost and subdomains of ghe.com. Other plain host names use the latter, following the [gh environment reference](https://cli.github.com/manual/gh_help_environment). |
| `GH_HOST` | the caller's value, only when it is a plain host name |
| `PATH` | inherited for executable lookup |
| `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER`, `NO_COLOR` | set to `1` |
| `GH_PAGER`, `PAGER` | set to `cat` |
| other variables | omitted, including `GITHUB_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` and `XDG_CONFIG_HOME` |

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

The review gate is on until you type /ork:review-pr --done. It comes back when a new review starts, also one Claude starts for you, and it can come back in a very long conversation. Type the command again to release it, or use /clear. A resumed session starts without the gate, so start the review again there.

A report or a refused start leaves the gate on. A release survives compaction only when the hook can trace it through valid links within the last 32 MiB of the transcript. Posting requires `--post` in the current turn. Consent does not survive compaction.

`skill/review-post-gate` denies every raw `gh` call while armed, reads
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
repository only, read-only Contents, Pull requests and Actions for CI, with an expiry of 30 days or less and a rotation date. Which
fine-grained permissions `gh pr checks` and `gh run view` need is not verified here.
`claude` is found on absolute `PATH` entries only.

## Read-only reviewers

Every reviewer, refuter and checker the review starts is the `ork:review-reader` agent
type, and only the two workflows (`review-fanout.js`, `rule-check.js`) start it.
There is no Agent tool mode and no Agent Teams mode, and no other agent type anywhere
in the skill. Its declared tools are Read, Grep and Glob. The workflow `agent()` call takes an `agentType` and no
tools option, so the agent definition is the only handle, and
`tests/skills/structure/test-review-pr-reviewers-readonly.mjs` fails if any file under
the skill names another type, if the skill calls Agent or Task directly, if
the definition grants a tool outside the three or stops naming the others in
`disallowedTools` (Bash, Write, Edit, MultiEdit, NotebookEdit, Agent, Task, SendMessage,
Skill, WebFetch, WebSearch, ToolSearch and `mcp__*`), or if a document makes a claim
this section does not support. Whether a workflow agent really gets no `ToolSearch`
under that definition is the live check below.

The reviewers read files the gated main thread staged, each printed as a path and
passed to the workflow:

- the diff: `gh-read.mjs pr diff <n> --stage` or `git-read.mjs diff <range> --stage`
  writes `diff.patch` and prints only the path, passed as `diffFile`. With no
  `diffFile` the workflows start nothing: `review-fanout` returns `not-reviewed` and
  `rule-check` returns `unchecked` with every rule listed.
- CI evidence: `gh-read.mjs pr checks <n> --stage` writes `checks.txt` (also when gh
  exits 1 for a failed check or 8 for a pending one; the exit code is passed on) and
  `gh-read.mjs run view <id> --log-failed --stage` creates a distinct `ci-log-<uuid>.txt` per call with exclusive creation. The paths go
  in `evidence`, and every producer and refuter prompt lists them by file name. A
  prompt mentions CI evidence only when some was staged.
- Where the files go: under `CLAUDE_JOB_DIR` when it is set (an absolute path to an
  existing directory, else nothing is staged), in a `review-input` dir 0700 with files
  0600 and never through a symlink; when it is unset or empty (an ordinary foreground
  session) each stage call gets its own fresh directory under the temp dir made by
  `mkdtemp` (0700). Those directories are not removed afterwards.
- `allowRuns` is ignored and always false: no reviewer runs anything. A command result
  the review needs is run in the main thread through the gated scripts and staged or
  passed in (`failingChecks` names the failing checks for the verdict floor).

A reader can still READ any file the Read tool can open, including `~/.netrc`, a key
file or a token file, because Read is not confined to the repo; "stay inside the repo"
in its definition is an instruction. Keep sensitive file contents out of findings
and the review body. `post-review.mjs` checks for gh tokens, personal access tokens
and private key headers, but it can miss other secrets.

## Known limits

What holds, and what does not:

- Checked live on Claude Code 2.1.347: five workflow readers used only Read, Grep and
  StructuredOutput and returned their findings. Their configured tools exclude shell and messaging.
- Claude Code registers a skill's hook when the skill loads. `claude --resume` starts a new
  process that has the review in context but not the gate (measured on 2.1.347).
- Claude Code can start the hook before it writes the row of the current call. The gate waits
  up to 1.5 s for that row. Without it the gate stays on.
- While the gate is on, a Bash or Monitor command over 64 KiB (UTF-8 bytes) is refused before it is parsed.
- An Agent or Task call requires type `ork:review-reader` and no name or team.
  Workflow accepts the two review workflows by name or exact path. Skill accepts
  their names. The gate refuses workflow resume, remote or team agents,
  TeamCreate, SendMessage, WebFetch, WebSearch, RemoteTrigger and PowerShell.
  The wildcard gate denies unlisted parent tools it receives. The review gate reads the complete call up to 16 MiB. Larger calls block even after release because the runner cannot verify the release. See the tool policy in SKILL.md.
- On top of that the gate refuses Bash, Monitor and the spawn tools while the session
  holds a credential it can see: the four token variables, or a `hosts.yml` login in the
  effective gh config dir. A `hosts.yml` file counts even when it names only a user. The gate cannot see
  a keyring-only login without that file, a git credential
  helper, SSH keys, `~/.netrc`, or a variable that only the Bash shell's startup files
  export. A hook cannot take a variable out of a running session, so it refuses the run
  instead. The gate cannot stop a model set on getting around it; it reads command text.
- The skill's own scripts limit what they start: `resolve-target.sh` starts git with
  the four token variables removed and `GH_CONFIG_DIR` at an empty dir (a credential
  helper could still use a login the keychain holds, and the commands run there start
  none), `gh-read.mjs` and `collect-rules.mjs` start gh from an empty environment,
  `git-read.mjs` builds its environment from nothing.
- Posting: `post-review.mjs` starts gh bound to the user's login, only after
  `--post`. The launcher records the dir the user had in `ORK_POST_GH_CONFIG_DIR` and
  gh gets exactly that as `GH_CONFIG_DIR`; with nothing recorded `GH_CONFIG_DIR` is
  removed so gh uses its default dir. The dir must be an absolute plain path (letters,
  digits and `_ . / -`, no `..`): the launcher and the poster apply the same rule, so
  a dir with a space is refused before claude starts. Which account gh picks within
  that dir was not measured.
- The wrapper and the gate agree on plain words: no `@`, no bare `-`.
- Set `GH_HOST` before launch for GitHub Enterprise Server reads. The poster refuses any session with `GH_HOST` set.
- gh and claude are found on absolute `PATH` entries only. An absolute entry can still
  point inside the checkout under review; the check does not cover that.
- The release bundle (`hooks/dist`) is rebuilt at release, so a plugin installed from
  a commit before that carries the previous gate.
- Not checked live: a spawned `review-reader` that tries a shell, `ToolSearch` or an MCP
  tool, a real compaction after a release, and a real post from a launcher session.
