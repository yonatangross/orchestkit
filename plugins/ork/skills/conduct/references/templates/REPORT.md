# REPORT <job-id>

<!-- A lane writes this to <WORK>/inbox/REPORT-<job-id>.md (full path), once, at the end.
     Never overwrite one: if the name exists in inbox/ or inbox/done/, add -2, -3 and so on.
     Then it sends one line: ROLL <branch> <sha>, or BLOCKED, or NEED. -->

Status: `<DONE | BLOCKED | FAILED>`

## Question for the conductor (only if BLOCKED, directly under Status)
<The one thing you need answered, with the options you see.>

## What I did
- <Short list.>

## Evidence
- Branch and commit: `<branch>` at `<40-character sha>` (pushed: yes or no, read back with git ls-remote)
- Tests: `<the summary line, pasted, for example "42 passed, 0 failed">`
- Checks run locally: `<names>`

## Not done or not checked
- <Be honest. Anything you did not verify goes here, tagged CLAIMED.>

## Budget used
<Time or tokens, roughly.>
