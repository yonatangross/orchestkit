#!/usr/bin/env bash
# Which heavy gates does this CI run owe? (GICU-lite, 2026-12-08)
#
# Prints three lines to stdout:
#   deps=true|false    Dependency Audit job
#   hooks=true|false   Hook Coverage job
#   full=true|false    the full-suite warnings ratchet step in "Agents & Skills"
#
# Policy:
#   push to main       none: the nightly run and the release PR own the heavy gates
#   release PR         all
#   other pull_request only what its changed files touch
#   anything else      all (schedule, workflow_dispatch, merge_group, unknown)
#
# Fails closed: a file list that cannot be read exits 1 with nothing on stdout,
# and every consumer in ci.yml treats a missing answer as "run it".
#
# Env: EVENT_NAME, and for pull_request HEAD_REF, PR_NUMBER, GITHUB_REPOSITORY,
# GH_TOKEN. Test seam: HEAVY_SCOPE_FILES names a file listing changed paths.
set -euo pipefail

emit() { printf 'deps=%s\nhooks=%s\nfull=%s\n' "$1" "$2" "$3"; }

case "${EVENT_NAME:?EVENT_NAME is required}" in
  push) emit false false false; exit 0 ;;
  pull_request) ;;
  *) emit true true true; exit 0 ;;
esac

if [[ "${HEAD_REF:-}" == release-please--* ]]; then
  emit true true true
  exit 0
fi

list="$(mktemp "${TMPDIR:-/tmp}/ork-scope.XXXXXX")"
trap 'rm -f "$list"' EXIT
if [[ -n "${HEAVY_SCOPE_FILES:-}" ]]; then
  cat "$HEAVY_SCOPE_FILES" > "$list"
else
  # previous_filename: a rename OUT of a watched path still counts as touching it.
  gh api --paginate \
    "repos/${GITHUB_REPOSITORY:?}/pulls/${PR_NUMBER:?}/files" \
    --jq '.[] | .filename, (.previous_filename // empty)' > "$list"
fi

# awk counts non-empty lines and exits 0 on zero, where grep -c would exit 1.
count="$(awk 'NF { n++ } END { print n + 0 }' "$list")"
# Zero files cannot clear a gate, and the files endpoint truncates at 3000.
if [[ "$count" -eq 0 || "$count" -ge 3000 ]]; then
  echo "heavy-scope: $count changed files, running everything" >&2
  emit true true true
  exit 0
fi

deps=false hooks=false full=false
while IFS= read -r f; do
  # The gate's own wiring: a change here runs everything it gates.
  case "$f" in
    .github/workflows/ci.yml|.github/actions/*|scripts/ci/*|tests/run-all-tests.sh|tests/warnings-baselines.txt)
      deps=true hooks=true full=true ;;
  esac
  case "$f" in
    package.json|*/package.json|*package-lock.json|*npm-shrinkwrap.json|*pnpm-lock.yaml|*yarn.lock|.npmrc|*/.npmrc|*pyproject.toml|*requirements*.txt|*uv.lock|*poetry.lock|.github/scripts/*audit*|.claude/audit-allowlist.json)
      deps=true ;;
  esac
  case "$f" in
    src/hooks/*|tests/coverage/*) hooks=true ;;
  esac
done < "$list"

emit "$deps" "$hooks" "$full"
