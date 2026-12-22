#!/usr/bin/env bash
# A tag in a disposable bare repository. No checkout or network is needed.
set -euo pipefail
repo=${1:?bare directory}
version=${2:?version}
omit=${3:-}
git init --bare -q "$repo"
export GIT_DIR="$repo" GIT_INDEX_FILE="$repo/index"
for file in .claude-plugin/plugin.json hooks/hooks.json hooks/bin/run-hook.mjs hooks/review-scripts.json \
            hooks/dist/pretool.mjs hooks/dist/posttool.mjs hooks/dist/skill.mjs; do
    [[ "$file" == "$omit" ]] && continue
    data='fixture'
    if [[ "$file" == .claude-plugin/plugin.json ]]; then
        data=$(jq -nc --arg version "$version" '{name:"ork-guards",version:$version,description:"Optional checks."}')
    fi
    oid=$(printf '%s' "$data" | git hash-object -w --stdin)
    git update-index --add --cacheinfo "100644,$oid,plugins/ork-guards/$file"
done
git update-ref "refs/tags/v$version" "$(git write-tree)"
