#!/usr/bin/env bash
# Exercise the real pin lookup with a local origin and no inherited checkout.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ork-alpha-fetch.XXXXXX")" || exit 1
work="$(cd "$work" && pwd -P)"
trap 'rm -rf "$work"' EXIT
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
unset GIT_SHALLOW_FILE GIT_NAMESPACE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
export TMPDIR="$work" GIT_CEILING_DIRECTORIES="$work"
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

# The pin has a parent. A depth-one fetch would hide that parent in a full clone.
origin="$work/origin"
git init -q -b main "$origin"
for path in .claude-plugin/marketplace.json .release-please-config.json .devin-plugin/plugin.json \
            .github/workflows/release.yml scripts/bump-stable-pin.sh scripts/lib/semver.sh; do
    mkdir -p "$origin/$(dirname "$path")"
    cp "$root/$path" "$origin/$path"
done
pin=$(jq -er '.plugins[] | select(.name == "ork") | .source.ref' "$origin/.claude-plugin/marketplace.json")
git -C "$origin" add .
git -C "$origin" commit -qm base
base=$(git -C "$origin" rev-parse HEAD)
git -C "$origin" commit -qm stable --allow-empty
git -C "$origin" tag -- "$pin"
git -C "$origin" commit -qm tip --allow-empty

check_clone() {
    local dir="$work/$1" shallow="$2" count
    shift 2
    git clone -q --no-tags "$@" "file://$origin" "$dir"
    [[ $(git -C "$dir" rev-parse --is-shallow-repository) == "$shallow" ]]
    if git -C "$dir" show-ref --verify --quiet "refs/tags/$pin"; then
        echo "Unexpected pin before fetch"
        return 1
    fi
    count=$(git -C "$dir" rev-list --count HEAD)
    if [[ "$shallow" == false ]]; then
        [[ $(git -C "$dir" merge-base HEAD "$base") == "$base" ]]
    fi
    (cd "$dir" && CLAUDE_PROJECT_DIR="$dir" bash "$here/test-alpha-channel.sh" --skip-writer) >"$dir.log" || {
        cat "$dir.log"
        return 1
    }
    git -C "$dir" show-ref --verify --quiet "refs/tags/$pin"
    if [[ $(git -C "$dir" rev-parse --is-shallow-repository) != "$shallow" ]]; then
        echo "FAIL: fetching $pin changed shallow status in ${dir##*/} clone"
        return 1
    fi
    if [[ "$shallow" == false ]]; then
        [[ $(git -C "$dir" rev-list --count HEAD) == "$count" ]]
        [[ $(git -C "$dir" merge-base HEAD "$base") == "$base" ]]
    fi
    echo "PASS: ${dir##*/} clone fetched $pin and preserved history"
}

check_clone full false
check_clone shallow true --depth=1
