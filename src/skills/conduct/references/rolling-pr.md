# Rolling PR: one per repo per day

Lanes never open or merge PRs. The conductor opens and updates one rolling PR per repo per day and folds each lane's ROLL into it. The operator merges it, or the conductor when the operator allowed that merge. One review and one CI run cover the day's work instead of one per lane.

```
 main ─────────────────────────────────────────────────────────▶
   ▲        ▲        ▲        ▲        ▲        ▲
   │ fold 1 │ fold 2 │ fold 3 │ fold 4 │ fold 5 │ fold 6
 branch1  branch2  branch3  branch4  branch5  branch6      one PR: rolling-<date>
```

## The fold queue

A ROLL is `ROLL <branch> <sha>`. The conductor adds the branch to the day's queue only after verifying the sha with `git ls-remote --heads origin <branch>`. The queue is a list in `STATE.md`: branch, sha, state (queued, folded, held). It is a plan, not proof: whether a branch is folded is read from the remote each time.

## Fold order

1. Branches others depend on go first.
2. Branches that touch the most files go last, so a conflict shows up in a small fold.
3. A held branch (HOLD on its own diff) stays out until its fix is rolled.

## How to fold

- Each fold is a signed merge into the rolling branch. Fold one branch at a time. First fetch and check that the rolling branch does not already contain the sha (`git merge-base --is-ancestor <sha> origin/<rolling-branch>`); if it does, skip the fold. Also skip it when a merged rolling PR lists that sha: a squash merge keeps no ancestry.
- After each fold, run `git show --remerge-diff <merge>`. Zero lines means no conflict was resolved by hand. A non-empty result is a hand-resolved conflict: nobody reviewed that code, so it is named in the PR body and sent to review.
- Keep the merge base visible. If main moves, merge main into the rolling branch as its own signed merge, never a rebase of published history.

## The PR body

Open the PR only when none is open for the rolling branch; otherwise a push updates it. List every folded branch with its sha. A branch in the history that is not in the list is a finding: the reviewer reviews it too and says so. Name the required PR artifacts the repo expects (for example a playground directory named from the branch) and check they exist for the rolling branch name before opening the PR, since a prefix the repo does not exempt turns a required check red.

## Conflicts

- Two branches changing the same lines: the second fold conflicts. Abort it and brief a lane to bring that branch up to date with the rolling branch; the conductor does not edit code. Run the two jobs in sequence next time, or merge them into one job.
- A folded branch deletes something another artifact still relies on (a rule file naming a function that no longer exists): the reviewer finds it; a lane fixes it and rolls a new sha.

## Example

On 9 December 2026 a rolling PR folded six branches in a fixed order. The brief listed five. The sixth deleted a cost estimator module and its test, which left a shipped skill rule pointing at a function that no longer existed. The reviewers caught it because they compared the fold list against the PR history. All six folds showed zero lines under `--remerge-diff` and all were signed.
