#!/usr/bin/env bash
# Print staged release bundles that are feature edits, not inherited from main.
set -euo pipefail
incoming_main=false
# silent: merge-ref-probe
if git rev-parse --verify MERGE_HEAD >/dev/null 2>&1 \
  && git merge-base --is-ancestor MERGE_HEAD refs/remotes/origin/main 2>/dev/null; then  # silent: merge-ref-probe
  incoming_main=true
fi
# The staged changes, read here NUL-delimited and unquoted (a caller's newline list
# carries git's display form, which hides a quoted name). --no-renames lists a
# rename as a delete plus an add.
list="$(mktemp "${TMPDIR:-/tmp}/ork-dist-paths.XXXXXX")"
trap 'rm -f "$list"' EXIT
for dir in src/hooks/dist plugins/ork/hooks/dist plugins/ork-guards/hooks/dist; do
  git -c core.quotePath=false diff --cached -z --no-renames --name-status -- "$dir" >> "$list"
done
# What the base builds and what the staged tree builds. Never the working tree.
names_sh="$(git rev-parse --show-toplevel)/scripts/ci/hook-bundle-names.sh"
# silent: an unreadable inventory leaves its list empty, which refuses every deletion below
base_names="$(bash "$names_sh" --rev refs/remotes/origin/main 2>/dev/null)" || base_names=""
head_names="$(bash "$names_sh" --index 2>/dev/null)" || head_names=""  # silent: same, fails closed
while IFS= read -r -d '' status && IFS= read -r -d '' path; do
  # Compare the index, not the worktree: a local build may have run already.
  if "$incoming_main" && git diff --cached --quiet MERGE_HEAD -- ":(literal)$path"; then
    continue
  fi
  # Plain restore to the origin/main tip (no MERGE_HEAD) is inherited too.
  # Matches ci.yml's release-owned gate: equals the base tip, not mid-merge.
  if git diff --cached --quiet refs/remotes/origin/main -- ":(literal)$path"; then
    continue
  fi
  # The split retires this entire install path. Permit only deletions,
  # and only once the index registers the guard plugin instead of ork.
  if [[ "$status" == D && "$path" == plugins/ork/hooks/dist/* ]] \
    && git cat-file -e :plugins/ork-guards/hooks/hooks.json 2>/dev/null \
    && ! git cat-file -e :plugins/ork/hooks/hooks.json 2>/dev/null; then
    continue
  fi
  # Deleting a bundle neither the base nor the staged tree builds is not a bundle
  # rewrite (same exception as ci.yml). Anything else stays refused.
  if [[ "$status" == D && "$path" == *.mjs && -n "$base_names" && -n "$head_names" ]]; then
    name="$(basename "$path" .mjs)"
    if [[ "$name" =~ ^[A-Za-z0-9_-]+$ ]] \
      && ! grep -qxF -- "$name" <<< "$base_names" && ! grep -qxF -- "$name" <<< "$head_names"; then
      continue
    fi
  fi
  printf '%s\n' "$path"
done < "$list"
