# BRIEF <job-id>

<!-- The conductor copies this to <WORK>/BRIEF-<job-id>.md. A lane gets this file and nothing else.
     <WORK> is the full path of the work folder, for example ~/conductor/.conductor -->

- Job id: `<job-id>` (it is also your branch name and your report's name)
- Model: `<small | mid | top>`, because `<one line>`
- Tools allowed: `<for example: git, test runner; no web>`

## Goal
<One or two sentences: what should be true when this is done.>

## Finish line
<Something you can check. Example: "Branch pushed, new test test_plus_sign_email passes, ROLL reported with the sha.">

## Budget
<Time, tokens or money. Stop at whichever comes first and report what you have.>

## Known already
- <What was tried, what was ruled out, links to logs or issues.>
- Read first: `<file paths>`

## Scope
- May touch: `<paths>`
- Must not touch: `<paths>`, anything outside the repo, any secret.

## Where to work
Create your own worktree off the latest remote main: `<repo>/.worktrees/<job-id>`, branch
`<job-id>`. Assert `pwd` and the current branch after every `cd`. Never touch a tree that is
another live session's working directory. Do not open a PR. Do not merge.
<For a lane that replaces an ended one, write this instead: work in `<the old worktree>`, or in a
new one from the pushed branch at `<sha>`. Keep what is there; do not start over from main.>

## Rule for doubt
If something is unclear or risky, do not guess. Say BLOCKED, put the question directly under it,
and stop. If a permission is denied, say NEED and stop; do not route around it.

## Report
Send `PLAN` (one line) first and keep working. When you finish, fail or get blocked, write
`<WORK>/inbox/REPORT-<job-id>.md` (full path) from the REPORT template. Never overwrite a report:
if that name exists in `inbox/` or `inbox/done/`, add `-2`, `-3` and so on. Commit and push your
branch before you stop. Then send one line:
- Finished and pushed: Status DONE, send `ROLL <branch> <sha>`. Never send ROLL for anything else.
- Blocked: Status BLOCKED, send `BLOCKED` with the question, or `NEED` for a permission or decision.
- Failed: Status FAILED, send `BLOCKED` with what failed. Name any pushed work in the report.
