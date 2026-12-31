#!/usr/bin/env bash
# scripts/ci/check-no-hooks.sh passes on this tree and fails on each way a hook can come back.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECK="$ROOT/scripts/ci/check-no-hooks.sh"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-no-hooks.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
# An inherited Git location would point the fixture at the real repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
# shellcheck source=../fixtures/git-isolate.sh
source "$ROOT/tests/fixtures/git-isolate.sh"
git_isolate "$WORK"

PASS=0
FAIL=0
expect() { # expect <0|1> <text in the output> <label> <repo>
  local rc=0 out
  out="$(bash "$CHECK" "$4" 2>&1)" || rc=$?
  if [[ "$rc" -eq "$1" && "$out" == *"$2"* ]]; then
    echo "PASS: $3"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $3 (exit $rc, want $1 with '$2')"
    printf '%s\n' "$out" | sed 's/^/    /'
    FAIL=$((FAIL + 1))
  fi
}

fixture() { # fixture <name>: a clean tree, path in $REPO
  REPO="$WORK/$1"
  mkdir -p "$REPO/manifests" "$REPO/src/skills/a" "$REPO/src/agents" "$REPO/plugins/ork/.claude-plugin"
  echo '{"name":"ork"}' > "$REPO/manifests/ork.json"
  echo '{"name":"ork"}' > "$REPO/plugins/ork/.claude-plugin/plugin.json"
  # The word in the body is not a registration.
  printf -- '---\nname: a\n---\nhooks:\n' > "$REPO/src/skills/a/SKILL.md"
  printf -- '---\nname: b\n---\n' > "$REPO/src/agents/b.md"
  git -C "$REPO" init -q
  git -C "$REPO" add -A
}

expect 0 "PASS" "this repository ships no hooks" "$ROOT"

fixture clean
expect 0 "PASS" "a clean fixture passes" "$REPO"

fixture untracked
mkdir -p "$REPO/src/hooks/node_modules"
echo x > "$REPO/src/hooks/node_modules/x"
expect 0 "PASS" "an untracked leftover is ignored" "$REPO"

fixture source
mkdir -p "$REPO/src/hooks"
echo '{}' > "$REPO/src/hooks/hooks.json"
git -C "$REPO" add -A
expect 1 "tracked hook file: src/hooks/hooks.json" "a tracked src/hooks file fails" "$REPO"

fixture guards
mkdir -p "$REPO/plugins/ork-guards/hooks/dist"
echo x > "$REPO/plugins/ork-guards/hooks/dist/a.mjs"
git -C "$REPO" add -A
expect 1 "plugins/ork-guards/hooks/dist/a.mjs" "a tracked guards bundle fails" "$REPO"

fixture built
mkdir -p "$REPO/plugins/ork/hooks"
expect 1 "plugins/ork has a hooks folder" "a hooks folder in the built plugin fails" "$REPO"

fixture manifest
echo '{"name":"ork","hooks":"all"}' > "$REPO/manifests/ork.json"
expect 1 "manifests/ork.json declares hooks" "a hooks key in the manifest fails" "$REPO"

fixture skill
printf -- '---\nname: a\nhooks:\n  Stop: []\n---\n' > "$REPO/src/skills/a/SKILL.md"
expect 1 "src/skills/a/SKILL.md registers hooks" "skill frontmatter hooks fail" "$REPO"

fixture agent
printf -- '---\nname: b\nhooks: {}\n---\n' > "$REPO/src/agents/b.md"
expect 1 "src/agents/b.md registers hooks" "agent frontmatter hooks fail" "$REPO"

mkdir "$WORK/empty"
git -C "$WORK/empty" init -q
expect 1 "graded nothing" "an empty tree is not a pass" "$WORK/empty"

echo "Results: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
