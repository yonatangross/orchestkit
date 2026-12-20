# One job, file by file

A signup bug, as the files look on disk in the ROLL flow. Everything here is made up for the example. The conductor lives in `~/conductor/`, the project in `~/code/my-app/`.

## 1. You to the conductor

> The signup page crashes when the email has a plus sign. Fix it today. Budget: 45 minutes.

## 2. The conductor writes the brief

`~/conductor/.conductor/BRIEF-j1-signup-plus.md`

```markdown
# BRIEF j1-signup-plus

- Job id: j1-signup-plus
- Model: mid (Sonnet), because it needs a test and a small fix, no design
- Tools allowed: git, the test runner; no web

## Goal
Signing up with an email that has a plus sign (a+b@example.com) works.

## Finish line
Branch pushed, new test test_plus_sign_email passes, ROLL reported with the sha.

## Budget
45 minutes. Stop at whichever comes first and report what you have.

## Known already
- Crash log: "ValueError: invalid email" from validate_email in src/auth/forms.py
- Read first: src/auth/forms.py, tests/test_signup.py

## Scope
- May touch: src/auth/, tests/
- Must not touch: the database schema, anything outside the repo, any secret.

## Where to work
Create your own worktree off the latest remote main: .worktrees/j1-signup-plus,
branch j1-signup-plus. Assert pwd and the branch. Do not open a PR. Do not merge.

## Rule for doubt
If something is unclear or risky, do not guess. Say BLOCKED, put the question
directly under it, and stop.

## Report
Send PLAN first and keep working. At the end write
~/conductor/.conductor/inbox/REPORT-j1-signup-plus.md and send ROLL <branch> <sha>.
Commit and push your branch before you stop.
```

The conductor writes one line in `~/conductor/.conductor/STATE.md` and adds a row to the In flight table:

```
- 2026-01-14 09:02: started j1-signup-plus (Sonnet, 45 min). Next: wait for PLAN. Waiting on you: 0.
```

## 3. The lane sends PLAN, then gets stuck and says so

```
PLAN j1-signup-plus: write failing test, fix regex in validate_email, push branch.
```

Later:

```
BLOCKED j1-signup-plus
Should a+b@example.com be the same account as a@example.com?
Option A: different accounts (no data change).
Option B: same account (needs a data migration).
```

## 4. The conductor asks you, with a recommendation

> j1 needs one product call: is a+b@example.com the same account as a@example.com? I recommend A, different accounts: it fixes the crash today with no migration, and B can follow later as its own job.

You: "A." The conductor writes the answer under "Known already" and sends it to the same lane, which continues in the same worktree.

## 5. The lane finishes: ROLL

`~/conductor/.conductor/inbox/REPORT-j1-signup-plus.md`

```markdown
# REPORT j1-signup-plus

Status: DONE

## What I did
- Fixed the regex in validate_email to allow "+".
- Kept accounts separate (operator answer A).

## Evidence
- Branch j1-signup-plus at 8d41e07 (pushed: yes)
- Tests: "42 passed, 0 failed"

## Not done or not checked
- Did not test other special characters beyond "+" and ".".
```

And the one-line message: `ROLL j1-signup-plus 8d41e07...` (the full 40 characters in real use).

## 6. The conductor verifies, folds, and a leg reads

The conductor runs `git ls-remote --heads origin j1-signup-plus`, sees 8d41e07, reads the test line, checks that the rolling branch does not contain it yet, and folds the branch into the day's rolling PR. This is a docs-and-auth-forms change, not a security path, so one review leg reads the head. The conductor first checks that this leg has not already read that sha:

```
Verdict for the rolling PR head: LAND. Nit: the test could also cover "a.b+c@example.com".
reviewer: opus-leg
reviewed-sha: <the 40-character head>
verdict: LAND
```

## 7. Ready to merge, said plainly

```
- 2026-01-14 09:41: j1-signup-plus VERIFIED at 8d41e07, folded, LAND at the rolling head.
  Next: your merge. Waiting on you: 1.
```

> j1 fixes plus-sign signups, test added, checks green on the rolling head, reviewed LAND at that sha, all VERIFIED. Ready for your merge. Done 0, running 0, waiting on you 1.

## 8. After you merge

You merge the rolling PR (or the conductor does, when you allowed that merge) with the head sha named. On the next beat the conductor reads the PR back, sees state MERGED, closes the lane, and the worktree is removed by exact path:

```
- 2026-01-14 09:50: j1-signup-plus MERGED (read back from the host). Closed. Waiting on you: 0.
```
