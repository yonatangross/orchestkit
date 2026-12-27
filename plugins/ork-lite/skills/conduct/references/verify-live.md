# Verify live

A lane's report, a subagent's "all fixed" and your own memory are hypotheses. The conductor reads the real state before it says done.

## What you read yourself

| Claim | Read it with | Pass means |
|---|---|---|
| "pushed" | `git ls-remote --heads origin <branch>` | the sha equals the one named |
| "CI green" | the checks of the current head, by name | an explicit SUCCESS for each required check, on this sha |
| "merged" | the PR's state from the host | state is MERGED |
| "file on main" | `git show origin/main:<path>` or grep the symbol the change introduced | the symbol is there |
| "tests pass" | the summary line | the pass count, not an exit code |
| "the lane is running" | the lane's status on the host, read this turn | it shows running; write the time you read it |
| "report written" | list or read the file | it exists and says what the lane said |
| time | `date` | never a guess |

## What you never trust

- A push that "completed" with no read back (a rejected hook or filtered ref still exits 0).
- A subagent's "all fixed" without the compiler or the test run on the real tree.
- A quiet lane or an empty pane as proof that a lane ended, or a status from an earlier turn as proof that it runs.
- A PR description in place of the diff.
- A green result that belongs to an older head.
- A cancelled or skipped check counted as passing: a "no failures, nothing pending" test passes a cancelled check, so require success by name.
- Merged is not deployed, and deployed is not verified: three separate facts, each needs its own probe.

## Rules

- Scope every check read to the current head. After a rebase or a merge of the base branch, earlier green runs say nothing about the new head.
- A PR blocked with no failing checks may have had its CI trigger never fire. Count the branch's workflow runs against a healthy sibling instead of reading the checks tab.
- Before renaming or folding workflows, list the check names each emits and diff them against the repo's branch protection: protection waiting on a name nothing emits blocks the merge with no red anywhere.
- A step that scans an empty or missing input is not a pass. Treat vacuous input as its own outcome.
- Tag everything VERIFIED (you ran or read it) or CLAIMED (someone told you).

## Example

A lane reported `ROLL docs/host-matrix-11 b992a637`. The conductor read `git ls-remote --heads origin docs/host-matrix-11` and saw the same sha before writing "pushed". The lane's `git push` had been still running its pre-push tests for twelve minutes; "in progress" was the honest word until the process ended and the branch showed up on the remote.
