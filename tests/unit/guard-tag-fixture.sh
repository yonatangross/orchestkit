#!/usr/bin/env bash
# A tag in a disposable bare repository. No checkout or network is needed.
set -euo pipefail
repo=${1:?bare directory}
version=${2:?version}
omit=${3:-}
mkdir -p "$repo"
# shellcheck source=SCRIPTDIR/../fixtures/git-isolate.sh
source "$(dirname "${BASH_SOURCE[0]}")/../fixtures/git-isolate.sh"
git_isolate "$repo"
git init --bare -q "$repo"
export GIT_DIR="$repo" GIT_INDEX_FILE="$repo/index"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Use actual package bytes, including the runner's transitive imports.
# Only the version is synthetic. The caller can remove or alter one file:
# a path (removed), or one of the named changes below.
cd "$root"
add() { git update-index --add --cacheinfo "100644,$2,$1"; }
for file in plugins/ork-guards/{.claude-plugin/plugin.json,hooks/hooks.json,hooks/bin/*.mjs,hooks/review-scripts.json,hooks/dist/*.mjs} \
            plugins/ork/.claude-plugin/plugin.json plugins/ork/skills/review-pr/scripts/* src/hooks/hooks.json; do
    short=${file#plugins/ork-guards/}
    [[ "$short" == "$omit" ]] && continue
    [[ -s "$file" ]] || { echo "Build ork-guards before testing the pin: $file missing" >&2; exit 1; }
    edit=(cat "$file")
    [[ "$file" == */.claude-plugin/plugin.json ]] && edit=(jq --arg version "$version" '.version = $version' "$file")
    case "$omit:$file" in
        bad-handler:*hooks/hooks.json) edit=(jq '.hooks.PreToolUse[0].hooks[0].args[1] = "pretool/absent"' "$file") ;;
        fewer-hooks:plugins/ork-guards/hooks/hooks.json) edit=(jq 'del(.hooks.Elicitation)' "$file") ;;
        other-build:*/dist/skill.mjs) edit=(sed 's|^// ork-build-id: .*|// ork-build-id: 0000000000000000|' "$file") ;;
        no-build-id:*/dist/*.mjs) edit=(sed 's|^// ork-build-id: .*|//|' "$file") ;;
        no-export:*/dist/skill.mjs) edit=(sed '/^export {/,/^}/{/scopedReview/d;}' "$file") ;;
        other-ork:plugins/ork/.claude-plugin/plugin.json) edit=(jq '.version = "0.0.1"' "$file") ;;
        no-options:plugins/ork-guards/.claude-plugin/plugin.json) edit=(jq --arg version "$version" '.version = $version | del(.userConfig)' "$file") ;;
        changed-script:*/scripts/stage-input.mjs) edit=(sed '$a\
// changed' "$file") ;;
        bad-pins:*/review-scripts.json) edit=(echo 'NOT JSON') ;;
    esac
    add "$file" "$("${edit[@]}" | git hash-object -w --stdin)"
done
[[ "$omit" == added-script ]] && add plugins/ork/skills/review-pr/scripts/extra.mjs "$(echo x | git hash-object -w --stdin)"
commit=$(GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t \
    git commit-tree "$(git write-tree)" -m fixture </dev/null)
git update-ref "refs/tags/v$version" "$commit"
if [[ "$omit" == off-main ]]; then
    commit=$(GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t \
        git commit-tree "$(git write-tree)" -m "another line" </dev/null)
fi
git update-ref refs/remotes/origin/main "$commit"
