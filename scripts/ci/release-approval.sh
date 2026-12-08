#!/usr/bin/env bash
# Decide the `release-approval` commit status for one pull request.
#
# A release PR (head release-please--*) passes only when the operator's latest
# decisive review is APPROVED and was given on the PR's current head. Every
# other PR passes. Prints `state=success|failure` and `description=...`.
#
# Fails closed: an unreadable PR or review list exits 1 with no verdict, so the
# required status is never posted as success by accident.
#
# Env: OPERATOR, PR_NUMBER, GITHUB_REPOSITORY, GH_TOKEN. Test seam:
# RELEASE_APPROVAL_PR and RELEASE_APPROVAL_REVIEWS name JSON files that stand in
# for the two API reads.
set -euo pipefail

: "${OPERATOR:?OPERATOR is required}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/ork-approval.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

if [[ -n "${RELEASE_APPROVAL_PR:-}" ]]; then
  cat "$RELEASE_APPROVAL_PR" > "$tmp/pr.json"
else
  gh api "repos/${GITHUB_REPOSITORY:?}/pulls/${PR_NUMBER:?}" > "$tmp/pr.json"
fi
head_ref="$(jq -er '.head.ref' "$tmp/pr.json")"
head_sha="$(jq -er '.head.sha' "$tmp/pr.json")"

verdict() {
  printf 'state=%s\ndescription=%s\nsha=%s\n' "$1" "$2" "$head_sha"
}

if [[ "$head_ref" != release-please--* ]]; then
  verdict success "Not a release PR"
  exit 0
fi

# Only the operator merges a release PR, by hand. An armed auto-merge would do
# it for whoever armed it, so it is red whatever the reviews say.
armed="$(jq -r 'if .auto_merge == null then "no" else "yes" end' "$tmp/pr.json")"
if [[ "$armed" == "yes" ]]; then
  verdict failure "Auto-merge is armed on a release PR: disable it, $OPERATOR merges by hand"
  exit 0
fi

if [[ -n "${RELEASE_APPROVAL_REVIEWS:-}" ]]; then
  cat "$RELEASE_APPROVAL_REVIEWS" > "$tmp/reviews.json"
else
  gh api --paginate "repos/${GITHUB_REPOSITORY:?}/pulls/${PR_NUMBER:?}/reviews" > "$tmp/reviews.json"
fi

# COMMENTED and PENDING do not change a reviewer's decision. -s joins the pages.
decision="$(jq -sr --arg who "$OPERATOR" '
  [ .[][]
    | select(.user.login == $who)
    | select(.state == "APPROVED" or .state == "CHANGES_REQUESTED" or .state == "DISMISSED") ]
  | last
  | if . == null then "none none" else "\(.state) \(.commit_id)" end' "$tmp/reviews.json")"

if [[ "$decision" == "APPROVED $head_sha" ]]; then
  verdict success "Release approved by $OPERATOR"
else
  verdict failure "Release PR needs an approving review from $OPERATOR on this head"
fi
