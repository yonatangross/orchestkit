#!/usr/bin/env bash
# Which heavy gates does this CI run owe? (lean-ci, 2026-12-08)
#
# Prints two lines to stdout:
#   deps=true|false    Dependency Audit job
#   hooks=true|false   Hook Coverage job
#
# Policy:
#   push to main       none: the nightly run and the release PR own the heavy gates
#   release PR         all
#   other pull_request only what its changed files touch
#   anything else      all (schedule, workflow_dispatch, merge_group, unknown)
#
# The changed-file list comes from git, between the two commit ids the event
# names (BASE_SHA and HEAD_SHA), NUL-delimited. It is bound to those commits, so a
# push that moves the PR head cannot change the answer for this run, and a
# filename with a space or a newline cannot be misread.
#
# Unsure means owe everything: no commit ids, a commit that cannot be fetched or
# resolved, a diff that fails, an empty list, a list with no real path, or a list
# at the old API cap of 3000 all print deps=true and hooks=true and exit 0. A broken
# runner (no git, no bash) still fails the job, and every consumer in ci.yml
# treats a missing answer as "run it".
#
# Env: EVENT_NAME, and for pull_request HEAD_REF, BASE_SHA, HEAD_SHA.
# Test seams: HEAVY_SCOPE_FILES names a newline-delimited list of changed paths;
# HEAVY_SCOPE_FILES_NUL names a NUL-delimited one (it wins when both are set).
set -euo pipefail

emit() { printf 'deps=%s\nhooks=%s\n' "$1" "$2"; }
all() {
  echo "heavy-scope: $1, running everything" >&2
  emit true true
  exit 0
}

case "${EVENT_NAME:?EVENT_NAME is required}" in
  push) emit false false; exit 0 ;;
  pull_request) ;;
  *) emit true true; exit 0 ;;
esac

if [[ "${HEAD_REF:-}" == release-please--* ]]; then
  emit true true
  exit 0
fi

list="$(mktemp "${TMPDIR:-/tmp}/ork-scope.XXXXXX")"
trap 'rm -f "$list"' EXIT
if [[ -n "${HEAVY_SCOPE_FILES_NUL:-}" ]]; then
  cat "$HEAVY_SCOPE_FILES_NUL" > "$list"
elif [[ -n "${HEAVY_SCOPE_FILES:-}" ]]; then
  tr '\n' '\0' < "$HEAVY_SCOPE_FILES" > "$list"
else
  [[ -n "${BASE_SHA:-}" && -n "${HEAD_SHA:-}" ]] || all "no base or head commit id in the event"
  # A depth limit would truncate history in a full clone and its linked worktrees.
  fetch_args=(--no-tags)
  if [[ $(git rev-parse --is-shallow-repository) == true ]]; then
    fetch_args+=(--depth=1)
  fi
  # --no-renames lists both sides of a rename, so a rename OUT of a watched
  # path still counts as touching it.
  git fetch "${fetch_args[@]}" -q origin "$BASE_SHA" "$HEAD_SHA" \
    || all "the base or head commit could not be fetched"
  git rev-parse --verify --quiet "${BASE_SHA}^{commit}" > /dev/null \
    || all "the base commit does not resolve"
  git rev-parse --verify --quiet "${HEAD_SHA}^{commit}" > /dev/null \
    || all "the head commit does not resolve"
  git diff --name-only -z --no-renames "$BASE_SHA" "$HEAD_SHA" > "$list" \
    || all "the diff between base and head failed"
fi

# Count every NUL record once, a record of only whitespace included: a bad
# record must not lower the count under the cap. The stream must end in a NUL, or
# the last record is unterminated and cannot be trusted.
count="$(tr -cd '\0' < "$list" | wc -c | tr -d '[:space:]')"
if [[ "$count" -eq 0 ]]; then
  all "no changed files"
fi
if [[ "$(tail -c 1 "$list" | od -An -tx1 | tr -d '[:space:]')" != "00" ]]; then
  all "the changed-file list ends in an unterminated record"
fi
# 3000 or more records is the old cap.
if [[ "$count" -ge 3000 ]]; then
  all "$count changed files"
fi

deps=false hooks=false
while IFS= read -r -d '' f; do
  # An empty or whitespace-only record is not a path: unsure, owe everything.
  if [[ "$f" =~ ^[[:space:]]*$ ]]; then
    all "the changed-file list holds an empty or whitespace-only record"
  fi
  # The gate's own wiring: a change here runs everything it gates.
  case "$f" in
    .github/workflows/ci.yml|.github/actions/*|scripts/ci/*|tests/run-all-tests.sh|tests/warnings-baselines.txt)
      deps=true hooks=true ;;
  esac
  case "$f" in
    package.json|*/package.json|*package-lock.json|*npm-shrinkwrap.json|*pnpm-lock.yaml|*yarn.lock|.npmrc|*/.npmrc|*pyproject.toml|*requirements*.txt|*uv.lock|*poetry.lock|.github/scripts/*audit*|.claude/audit-allowlist.json)
      deps=true ;;
  esac
  # The bun.lock side of the same job (Bun move, step 2): the lock, the Renovate config, and the
  # scan's own files. .github/scripts/check-lockfile-coverage.sh proves each of these owes the job.
  case "$f" in
    bun.lock|*/bun.lock|bun.lockb|*/bun.lockb|bunfig.toml|*/bunfig.toml|renovate.json|.github/scripts/*osv*|.github/scripts/check-lockfile-coverage.sh|tests/security/fixtures/bun-osv-planted/*)
      deps=true ;;
  esac
  case "$f" in
    src/hooks/*|tests/coverage/*) hooks=true ;;
  esac
done < "$list"

emit "$deps" "$hooks"
