#!/usr/bin/env bash
# release-guard: fail while auto-merge is armed on a release PR.
#
# DEFENSE IN DEPTH ONLY. Who may approve and merge a release is enforced by
# repository settings (code-owner review), not by this script.
#
# A check run belongs to a commit, not to a PR, so the verdict is computed from
# every open PR into main at this head: two PRs sharing a sha get the same
# answer, and an ordinary one cannot turn the release one green.
#
# Exit 0 clean, 1 armed. Unreadable input also exits non-zero: fail closed.
#
# Env: HEAD_SHA, PR_NUMBER, GITHUB_REPOSITORY, GH_TOKEN. Test seam:
# RELEASE_GUARD_PR and RELEASE_GUARD_SHA_PRS name JSON files that stand in for
# the two API reads.
set -euo pipefail

tmp="$(mktemp -d "${TMPDIR:-/tmp}/ork-guard.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

if [[ -n "${RELEASE_GUARD_PR:-}" ]]; then
  cat "$RELEASE_GUARD_PR" > "$tmp/pr.json"
  cat "${RELEASE_GUARD_SHA_PRS:?}" > "$tmp/at-sha.json"
else
  gh api "repos/${GITHUB_REPOSITORY:?}/pulls/${PR_NUMBER:?}" > "$tmp/pr.json"
  gh api --paginate "repos/${GITHUB_REPOSITORY:?}/commits/${HEAD_SHA:?}/pulls" > "$tmp/at-sha.json"
fi

# -s joins the single PR with every page of the list.
armed="$(jq -rs '
  [ .[] | if type == "array" then .[] else . end
    | select(.state == "open" and .base.ref == "main")
    | select(.head.ref | startswith("release-please--"))
    | select(.auto_merge != null)
    | .number ] | unique | map("#\(.)") | join(" ")' "$tmp/pr.json" "$tmp/at-sha.json")"

if [[ -n "$armed" ]]; then
  echo "::error::Auto-merge is armed on release PR ${armed}. Disable it; the operator merges by hand."
  exit 1
fi
echo "No armed auto-merge on a release PR at this head."
