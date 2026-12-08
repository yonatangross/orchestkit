#!/usr/bin/env bash
# The verdict of the `release-approval` check, as an exit code: 0 pass, 1 fail.
#
# A check run belongs to a commit, so the rule is a function of the head sha,
# whichever PR's event started the run:
#   - no open release PR into main (head release-please--* or release/*) has
#     this head: pass;
#   - a release PR has it and any other open PR has it too: fail;
#   - otherwise the release PR passes ONLY when the operator's latest decisive
#     review on it is APPROVED at this sha and auto-merge is not armed.
#
# Fails closed: an unreadable API, or no open PR found at the sha, is a failure.
#
# Env: OPERATOR, HEAD_SHA, PR_NUMBER, GITHUB_REPOSITORY, GH_TOKEN.
set -euo pipefail

: "${OPERATOR:?}" "${HEAD_SHA:?}" "${PR_NUMBER:?}" "${GITHUB_REPOSITORY:?}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/ork-approval.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "::error::$1"
  exit 1
}

# Every open PR, not the commit's association list: that one also holds PRs that
# only contain the commit and can miss forks. The triggering PR is read again on
# its own, so a lagging list cannot hide it.
gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls?state=open&per_page=100" > "$tmp/prs.json"
gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}" >> "$tmp/prs.json"

jq -s --arg sha "$HEAD_SHA" '
  [ .[] | if type == "array" then .[] else . end
    | select(.state == "open" and .head.sha == $sha) ]
  | unique_by(.number)' "$tmp/prs.json" > "$tmp/at-head.json"

total="$(jq 'length' "$tmp/at-head.json")"
[[ "$total" -gt 0 ]] || fail "No open PR has head ${HEAD_SHA}; nothing can be judged."

jq -r '.[] | select(.base.ref == "main")
  | select(.head.ref | startswith("release-please--") or startswith("release/"))
  | "\(.number) \(if .auto_merge == null then "no" else "yes" end)"' "$tmp/at-head.json" > "$tmp/release"

if [[ ! -s "$tmp/release" ]]; then
  echo "No release PR at this head."
  exit 0
fi

read -r number armed < "$tmp/release"
[[ "$total" -eq 1 ]] ||
  fail "Release PR #${number} shares head ${HEAD_SHA} with another open PR. Close the other one."
[[ "$armed" == "no" ]] ||
  fail "Auto-merge is armed on release PR #${number}. Disable it; ${OPERATOR} merges by hand."

gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/${number}/reviews" > "$tmp/reviews.json"
# COMMENTED and PENDING do not change a reviewer's decision.
decision="$(jq -sr --arg who "$OPERATOR" '
  [ .[][]
    | select(.user.login == $who)
    | select(.state == "APPROVED" or .state == "CHANGES_REQUESTED" or .state == "DISMISSED") ]
  | last
  | if . == null then "none none" else "\(.state) \(.commit_id)" end' "$tmp/reviews.json")"

[[ "$decision" == "APPROVED $HEAD_SHA" ]] ||
  fail "Release PR #${number} needs an approval from ${OPERATOR} on head ${HEAD_SHA}."
echo "Release PR #${number} approved by ${OPERATOR} at this head."
