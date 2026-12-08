#!/usr/bin/env bash
# Re-run the `release-approval` check where its answer may have changed.
#
# The check is the job's own conclusion, so changing it means running that job
# again. Targets: the head of every open release PR when REFRESH_RELEASE_HEADS
# is true (a review changed), and REFRESH_SHA when given (a PR opened, moved
# away from or closed on that sha). With MIN_CHECKS=2, REFRESH_SHA is re-run
# only if more than one PR already has a check there.
#
# A job still running cannot be re-run and may have read the old state, so the
# request is retried. Giving up is a failure, never silent.
#
# Env: GITHUB_REPOSITORY, GH_TOKEN, REFRESH_SHA, REFRESH_RELEASE_HEADS,
# MIN_CHECKS (default 1), RETRY_SECONDS (default 15).
set -euo pipefail

: "${GITHUB_REPOSITORY:?}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/ork-refresh.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
: > "$tmp/targets"
failed=0

# targets: "<min checks> <sha>"
if [[ "${REFRESH_RELEASE_HEADS:-false}" == "true" ]]; then
  gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls?state=open&base=main&per_page=100" > "$tmp/prs.json"
  jq -r '.[] | select(.head.ref | startswith("release-please--") or startswith("release/"))
    | "1 \(.head.sha)"' "$tmp/prs.json" >> "$tmp/targets"
fi
if [[ -n "${REFRESH_SHA:-}" ]]; then
  echo "${MIN_CHECKS:-1} ${REFRESH_SHA}" >> "$tmp/targets"
fi

while read -r min sha; do
  gh api --paginate \
    "repos/${GITHUB_REPOSITORY}/commits/${sha}/check-runs?check_name=release-approval&filter=latest&per_page=100" \
    > "$tmp/checks.json"
  # A GitHub Actions check run id is its job id.
  jq -r '.check_runs[] | select(.app.slug == "github-actions") | .id' "$tmp/checks.json" > "$tmp/jobs"
  count="$(awk 'NF { n++ } END { print n + 0 }' "$tmp/jobs")"
  [[ "$count" -ge "$min" ]] || continue
  while read -r job; do
    done_=0
    for _ in 1 2 3 4 5 6 7 8; do
      if gh api -X POST "repos/${GITHUB_REPOSITORY}/actions/jobs/${job}/rerun" < /dev/null > "$tmp/rerun.log" 2>&1; then
        done_=1
        break
      fi
      sleep "${RETRY_SECONDS:-15}"
    done
    if [[ "$done_" -eq 1 ]]; then
      echo "Re-running release-approval job ${job} at ${sha}."
    else
      echo "::error::Could not re-run release-approval job ${job} at ${sha}: $(head -c 300 "$tmp/rerun.log")"
      failed=1
    fi
  done < "$tmp/jobs"
done < "$tmp/targets"

exit "$failed"
