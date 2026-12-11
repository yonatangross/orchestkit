#!/usr/bin/env bash
# Usage: publish-directory-branch.sh <ref> [label]   (inside a clone with `origin`)
# <label> names the ref in the commit message and the log; default <ref>.
#
# Commits plugins/ork as it is at <ref>, at the same path and with nothing
# else, to the `directory` branch, and pushes. The plugin directory follows
# that branch. The first run creates it as an orphan; later runs add one
# commit on top when the content changed. The push is never forced.
set -euo pipefail

REF="${1:?usage: publish-directory-branch.sh <ref> [label]}"
LABEL="${2:-$REF}"
BRANCH=directory
PLUGIN=plugins/ork
HERE="$(cd "$(dirname "$0")" && pwd)"

source_sha=$(git rev-parse -q --verify "${REF}^{commit}") || { echo "unknown ref: $REF" >&2; exit 2; }
plugin_tree=$(git rev-parse -q --verify "${source_sha}:${PLUGIN}") || { echo "$LABEL has no $PLUGIN" >&2; exit 2; }

# Build the tree from git objects, so file modes and bytes are those of <ref>.
inner=$(printf '040000 tree %s\tork\n' "$plugin_tree" | git mktree)
tree=$(printf '040000 tree %s\tplugins\n' "$inner" | git mktree)

parent_args=()
remote=$(git ls-remote --heads origin "refs/heads/$BRANCH")
if [ -n "$remote" ]; then
  git fetch -q --no-tags origin "refs/heads/$BRANCH"
  parent=$(git rev-parse FETCH_HEAD)
  if [ "$(git rev-parse "${parent}^{tree}")" = "$tree" ]; then
    echo "$BRANCH already holds $PLUGIN of $LABEL ($source_sha); nothing to push"
    exit 0
  fi
  parent_args=(-p "$parent")
fi

bash "$HERE/check-directory-tree.sh" "$tree"

commit=$(git commit-tree "$tree" ${parent_args[@]+"${parent_args[@]}"} -m "chore: ${PLUGIN} from ${LABEL}" -m "Source commit: ${source_sha}")
git push origin "${commit}:refs/heads/${BRANCH}"
echo "pushed $commit to $BRANCH (source $source_sha)"
