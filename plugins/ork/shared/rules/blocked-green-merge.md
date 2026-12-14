# Green required checks, blocked merge (#5796)

When GitHub says "base branch policy prohibits the merge" or reports
`BLOCKED`, check the current PR head before asking for approval. Substitute
the actual PR number, owner, repo and head SHA in these read-only calls.

```bash
gh pr view NUMBER --json headRefOid,mergeStateStatus,reviewDecision
gh pr checks NUMBER --required --json name,state
gh api --paginate 'repos/OWNER/REPO/commits/SHA/check-runs?filter=all&per_page=100' --jq '.check_runs[] | [.name,.conclusion,.details_url] | @tsv'
```

The required summary can hide older runs. Across all pages, look for the
same required name with both a success and a cancelled run on that SHA.
Ignore optional checks. Confirm the workflow run ID from the cancelled
row's Actions URL (the number after `/runs/`, distinct from the job ID).
Propose `gh run rerun RUN_ID` for that run and wait for consent. After it
passes, recheck the SHA and merge state. A new head needs a fresh check.

Missing evidence leaves the cause open. Without a duplicate, check the
actual review decision and branch requirements before naming an approval
block. Never propose an admin merge or policy change.
