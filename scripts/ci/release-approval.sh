#!/usr/bin/env bash
# Decide the `release-approval` commit status for one head sha.
#
# A release PR (head release-please--* or release/*) is green ONLY when the
# operator's latest decisive review is APPROVED and was given on this exact
# head. No review, an older head, a dismissed review, a change request or
# anyone else's approval is red. An armed auto-merge is red as well. A head with
# no release PR is green.
#
# A status belongs to a commit, so the verdict is computed from every open PR
# into main whose head is this sha: all runs for a sha agree.
#
# Fails closed: unreadable input, or no open PR found at the sha, exits 1 with
# no verdict, and the caller has already posted `pending`.
#
# Prints `state=success|failure` and `description=...`.
# Env: OPERATOR, HEAD_SHA, GITHUB_REPOSITORY, GH_TOKEN, optional PR_NUMBER.
set -euo pipefail

: "${OPERATOR:?}" "${HEAD_SHA:?}" "${GITHUB_REPOSITORY:?}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/ork-approval.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

gh api --paginate "repos/${GITHUB_REPOSITORY}/commits/${HEAD_SHA}/pulls" > "$tmp/prs.json"
if [[ -n "${PR_NUMBER:-}" ]]; then
  gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}" >> "$tmp/prs.json"
fi

# -s joins every page and the single PR. head.sha matters: the commits endpoint
# also lists PRs that merely contain this commit.
jq -s --arg sha "$HEAD_SHA" '
  [ .[] | if type == "array" then .[] else . end
    | select(.state == "open" and .base.ref == "main" and .head.sha == $sha) ]
  | unique_by(.number)' "$tmp/prs.json" > "$tmp/at-head.json"

if [[ "$(jq 'length' "$tmp/at-head.json")" -eq 0 ]]; then
  echo "release-approval: no open PR into main at ${HEAD_SHA}; no verdict" >&2
  exit 1
fi

verdict() { printf 'state=%s\ndescription=%s\n' "$1" "$2"; }

jq -r '.[] | select(.head.ref | startswith("release-please--") or startswith("release/"))
  | "\(.number) \(if .auto_merge == null then "no" else "yes" end)"' "$tmp/at-head.json" > "$tmp/release"

if [[ ! -s "$tmp/release" ]]; then
  verdict success "Not a release PR"
  exit 0
fi

while read -r number armed; do
  if [[ "$armed" == "yes" ]]; then
    verdict failure "Auto-merge is armed on release PR #${number}: disable it"
    exit 0
  fi
  gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/${number}/reviews" > "$tmp/reviews.json"
  # COMMENTED and PENDING do not change a reviewer's decision.
  decision="$(jq -sr --arg who "$OPERATOR" '
    [ .[][]
      | select(.user.login == $who)
      | select(.state == "APPROVED" or .state == "CHANGES_REQUESTED" or .state == "DISMISSED") ]
    | last
    | if . == null then "none none" else "\(.state) \(.commit_id)" end' "$tmp/reviews.json")"
  if [[ "$decision" != "APPROVED $HEAD_SHA" ]]; then
    verdict failure "Release PR #${number} needs an approval from ${OPERATOR} on this head"
    exit 0
  fi
done < "$tmp/release"

verdict success "Release approved by ${OPERATOR}"
