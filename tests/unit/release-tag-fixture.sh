#!/usr/bin/env bash
# A release tag in a disposable repository, for tests of scripts/bump-stable-pin.sh.
#   release-tag-fixture.sh <dir> <version> [state...]
# The default tag is a plugins/ork without hooks at <version>, on origin/main.
# States: lite (carries ork-lite), bad-lite, hooks (ork has a hooks folder),
# other-version, no-ork, off-main, no-tag.
# The files exist only in the tag: the script must never read the working tree.
set -euo pipefail
dir=${1:?directory}
version=${2:?version}
shift 2
states=" $* "
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
# shellcheck source=SCRIPTDIR/../fixtures/git-isolate.sh
source "$(dirname "${BASH_SOURCE[0]}")/../fixtures/git-isolate.sh"
git_isolate "$dir"
git init -q "$dir"
cd "$dir"

has() { [[ "$states" == *" $1 "* ]]; }
add() { git update-index --add --cacheinfo "100644,$(git hash-object -w --stdin),$1"; }

ork_version=$version
if has other-version; then ork_version=0.0.1; fi
if ! has no-ork; then
    printf '{"name":"ork","version":"%s"}\n' "$ork_version" | add plugins/ork/.claude-plugin/plugin.json
fi
if has hooks; then echo '{"hooks":{}}' | add plugins/ork/hooks/hooks.json; fi
if has lite; then echo '{"name":"ork","description":"Lite"}' | add plugins/ork-lite/.claude-plugin/plugin.json; fi
if has bad-lite; then echo '{' | add plugins/ork-lite/.claude-plugin/plugin.json; fi

commit=$(git commit-tree "$(git write-tree)" -m release </dev/null)
if ! has no-tag; then git update-ref "refs/tags/v$version" "$commit"; fi
if has off-main; then commit=$(git commit-tree "$(git write-tree)" -m "another line" </dev/null); fi
git update-ref refs/remotes/origin/main "$commit"
