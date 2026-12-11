# outcomes: grade a finished skill run on what it left behind

`scripts/outcomes.mjs` grades one run of `commit`, `review-pr`, `create-pr` or `write-prd` by looking at the artifact, never at the agent's own account of the run. It has no network code and no hook calls it. Set `ORK_ANALYTICS_DIR` to use another directory.

**Nothing is written unless a person turned the setting on.** With the setting `off` (the default), unset, or unreadable, `record` prints the graded result on stdout and creates no file and no directory. With `seats`, it also appends one line to `~/.claude/analytics/skill-outcomes.jsonl`. Everything the recorder creates is readable by its owner only (directory 0700, files 0600).

## Commands

```bash
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill commit --repo . --since <sha before the run> --started-ms <ms>
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill review-pr --verdict verdict.md --diff pr.diff --started-ms <ms>
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill create-pr --pr-json pr.json --repo . --since <sha before the run> --started-ms <ms>
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill write-prd --prd PRD-name.md --started-ms <ms>
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" show
```

`--started-ms` (required) is the start of the run in milliseconds since the epoch, exactly 13 digits; without it, or with an empty, short or non-numeric value, every grade is `unknown`. `--since` is the sha of HEAD before the run. Other flags on `record`: `--ended-ms` (bucketed with `--started-ms`, never stored raw), `--cc-version 2.1.340` (kept only if it looks like a Claude Code version), `--model-family opus|sonnet|haiku|fable|other`, `--harness claude-code|other`.

## The four graders (code, not a model)

| Skill | Input | pass when | fail when | unknown when |
|:-|:-|:-|:-|:-|
| `commit` | a git repo and the sha before the run | HEAD is a new commit made after the run started that descends from that sha, every commit from the sha to HEAD has a Conventional Commit subject, and no commit in the range adds a token-shaped string (each commit is scanned, so one added and then removed still fails) | HEAD is the start sha, is not a descendant, any subject does not parse, or a token shape is in the range patch | no start sha, a sha the repo does not have, not a repo, or a patch git cannot read offline (a partial clone is never fetched) |
| `review-pr` | a verdict file and the diff | a verdict line (`Verdict: approve` or `request-changes`, any markdown dress), at least one finding or praise line, and every `file:line` and every finding names a place inside a hunk of the diff | no verdict line, no content, a finding with no location, or a location outside the diff | either file is missing or empty, or the diff has no `diff --git` header and `@@` hunk |
| `create-pr` | the output of `gh pr view --json number,title,state,url,headRefOid,createdAt` saved to a file, the repo and the sha before the run | the title is a Conventional Commit of at most 72 characters, and the record is anchored to this run: `url` names PR `number` on github.com, `headRefOid` is the repo's HEAD, HEAD is a new commit after `--since`, `createdAt` is after the run started, and the repo has a remote for that github.com repository with a remote-tracking ref at `headRefOid` (evidence the head was pushed) | the title is not, or is longer | any anchor is missing or does not match, the file is older than the run, not JSON, has no whole-number `number`, or a `state` other than OPEN, CLOSED, MERGED |
| `write-prd` | the PRD file | the 8 headings `## 1. Summary` to `## 8. Release` appear in order, each with at least 20 characters of body, outside code fences | any is missing, out of order, empty, or only inside a code fence | file missing or empty |

Every grade needs `--started-ms`, the start of the run: without it, or with an artifact written before it, the outcome is `unknown`. A missing or unreadable artifact is always `unknown`, never `pass`. Fenced code, indented code (four spaces or a tab) and HTML comments are not counted as part of a review or a PRD. The commit grader looks at every commit in the range, not only HEAD. The caller picks the repo, so the recorder cannot tell an unrelated checkout from the right one beyond the start sha, the run start time and the descendant check; and filler text under each PRD heading passes, which is a known limit of a code grader. The commit grader runs git with lazy fetch off, no textconv and no external diff program, so grading never reaches a network or runs a program named in repo config. The token check looks for four shapes (`ghp_`, `github_pat_`, `sk-`, `AKIA`); it is not a secret scan. Whether a finding was good stays in the offline eval set.

The `create-pr` record is a file the caller supplies; the recorder makes no network call to fetch a PR, so its `basis` is `caller_supplied`, not `artifact_check`. A `pass` therefore does not prove the PR exists: a PR number the caller names may be a nonexistent PR, and the recorder checks only the supplied file against local git (the head, the start sha, a remote for the PR's repository and a remote-tracking ref). The recorder says so on stderr whenever the basis is `caller_supplied`. `review-pr` does not write a verdict file by itself today: the caller saves the printed review and the diff and passes both in, so its basis is `caller_supplied` too.

## The record

One JSON line, a closed shape built from named fields only: `record_id`, `day`, `skill`, `version`, `channel`, `outcome`, `basis`, `grader`, `grader_version`, `failure_class`, `duration_bucket`, `harness`, `cc_version`, `model_family`, `consent_version`, and `seat` in `seats` mode. It never holds a prompt, a path, a repository or branch name, a commit sha, an error text or an account id. Nothing is copied from an argument or a file as free text: the plugin version comes from the plugin manifest and only if it is a plain version (`11.0.1`, or `11.1.0-alpha.3`), the Claude Code version must look like one, and the seat label is the one the person typed at consent. `failure_class` is `unknown` on a fail: sorting a failure into missing tool, context, constraint or unclear task is a human step.

## The setting, consent and withdrawal

`setting get` prints `{"share":"off","recording":false}` by default; `recording` is true only with an active grant.

`setting set seats` needs an interactive terminal with a person at it. It prints the consent text, asks for `YES` typed, then for a seat label (2 to 6 lowercase letters or digits). A flag cannot give consent and neither can a shell with no terminal: from a script it prints the text, changes nothing and exits 2. This check is friction, not proof that a person is there: a program that drives a pseudo terminal can type `YES`. **A model must never run `setting set seats`, and never write or edit `outcomes-setting.json` or `outcomes-consent.jsonl`.** Only a person turns recording on, at their own terminal. `method: tty_typed` is not proof of a person: it records that a line was typed at a terminal, not who typed it, and a later sender must not treat it as one. It writes the consent receipt first (a random install id, the time, the consent text version, the purpose, the method `tty_typed`), then the setting; if the receipt cannot be written, sharing stays off and the command fails. Every grant gets a new install id.

`setting set off` stops recording at once, deletes every row recorded under consent from `skill-outcomes.jsonl`, and then writes a `withdrawn` receipt. The consent receipts stay as an audit trail. If the receipt cannot be written the command exits non-zero, but recording is already off and the rows are gone; running it again writes the receipt. Running it when the setting is already off changes nothing and adds no receipt. Lines that are not JSON are kept, because they cannot be judged and are never sent. The lock file holds its owner's pid: it is broken only when that process is gone, never by age alone (a lock with no readable owner is broken after 30 seconds). A later sender must send only rows that carry a `consent_version`, and only while the setting is `seats`.

`public` is not available. This setting only gates what is stored; nothing is sent anywhere by this file.

## send: a dry run in this release

`outcomes.mjs send` prints the exact records that would be sent and sends nothing. There is no network code behind it and no confirm option: any option, or any word after `send`, makes it refuse with exit 2. It needs the `seats` setting with an active consent receipt for this install and the current consent text; with the setting off, unset, withdrawn or unreadable it prints nothing, creates nothing and exits 1 with `no_active_grant`.

The grant is checked with care, because a forged one would send rows the person never agreed to share. The setting file and the receipt file are read without following a link; each must be a regular file owned by the person running the command and not writable by group or world, and the analytics folder must be owned by that person and not writable by group or world (turning sharing on removes those two write bits from the folder). The last receipt must be a complete grant: `granted`, this install, the consent text in force now, purpose `skill-outcomes`, method `tty_typed` and a real time. Anything else counts as no grant.

It reads `skill-outcomes.jsonl` under the same lock as recording and withdrawal, and checks every row against the closed shape of the record above before listing it. A row with an extra key (a prompt, a path, a gap number), a missing key, a value outside its closed set, no consent version, another consent text, an impossible date, a duplicate `record_id` or a line that is not JSON is refused. A refusal names the line and a fixed reason, never a key or a value from the row. Output is one JSON object: `mode`, `sent: false`, `count`, `would_send` (the rows, in file order) and `refused`. Exit 1 when anything was refused, so a scheduled routine notices; the rows that passed are still listed, and a long list reaches the reader whole. Running it twice prints the same output and changes no file's content.

What would be sent is a fixed list of 15 keys: `record_id`, `day`, `skill`, `version`, `channel`, `outcome`, `basis`, `grader`, `grader_version`, `failure_class`, `duration_bucket`, `harness`, `cc_version`, `model_family` and `consent_version`. The seat label is not one of them: a person types it, and 2 to 6 lowercase letters or digits allow a first name, so it stays in the local record on this machine and is not listed. If a read fails, the command prints fixed text with no path and exits 1.
