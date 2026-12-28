# REVIEW <job-id>

<!-- Brief for a review leg. Give it the diff and the job's BRIEF, not your opinion.
     Use a different agent (ideally a different model) than the one that wrote the change.
     Security paths get two legs, two models, two reviewer names. -->

You are reviewing `<PR number or branch>` at head `<40-character sha>` for job `<job-id>`. Read
`<WORK>/BRIEF-<job-id>.md` for what it was meant to do. Do not edit code and do not merge.

Check:
1. Does the change do what the brief asked, and nothing else? Compare the list of folded
   branches in the PR body against the PR history; anything extra is yours to review too.
2. Is it correct? Look for bugs, missing cases, broken tests. Run the real code path where you can.
3. Is anything risky: secrets, data loss, security, a public effect?
4. Confirm the head with `git ls-remote` before you start and again before you answer.

Answer in `<WORK>/inbox/REPORT-<job-id>-review-<leg>-<first 8 of the sha>.md`, so two legs never
write the same file. Never overwrite a report: if that name exists in `inbox/` or `inbox/done/`,
add `-2`, `-3` and so on. Findings are MUST, SHOULD or NIT, each with
file, line, what is wrong and a fix. Say what you verified and what you did not. End with:

```
reviewer: <who>
reviewed-sha: <the full 40-character head sha you read>
verdict: LAND | CLEAR | HOLD
```

The verdict binds that sha only.
