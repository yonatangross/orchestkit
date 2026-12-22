#!/usr/bin/env bash
# A tag in a disposable bare repository. No checkout or network is needed.
set -euo pipefail
repo=${1:?bare directory}
version=${2:?version}
omit=${3:-}
git init --bare -q "$repo"
export GIT_DIR="$repo" GIT_INDEX_FILE="$repo/index"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/plugins/ork-guards"
# Use actual package bytes, including the runner's transitive imports.
# Only the version is synthetic. The caller can remove or alter one file.
cd "$root"
for file in .claude-plugin/plugin.json hooks/hooks.json hooks/bin/*.mjs hooks/review-scripts.json hooks/dist/*.mjs; do
    [[ "$file" == "$omit" ]] && continue
    [[ -s "$file" ]] || { echo "Build ork-guards before testing the pin: $file missing" >&2; exit 1; }
    if [[ "$file" == .claude-plugin/plugin.json ]]; then
        oid=$(jq --arg version "$version" '.version = $version' "$file" | git hash-object -w --stdin)
    elif [[ "$omit" == bad-handler && "$file" == hooks/hooks.json ]]; then
        oid=$(jq '.hooks.PreToolUse[0].hooks[0].args[1] = "pretool/absent"' "$file" | git hash-object -w --stdin)
    else
        oid=$(git hash-object -w -- "$file")
    fi
    git update-index --add --cacheinfo "100644,$oid,plugins/ork-guards/$file"
done
git update-ref "refs/tags/v$version" "$(git write-tree)"
