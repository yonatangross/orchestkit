#!/usr/bin/env bash
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ork-pre-commit-lint.XXXXXX")
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture/bin/git-hooks" "$fixture/tests/ci" "$fixture/scripts/ci" "$fixture/src/skills/demo" "$fixture/manifests"
cp "$ROOT/bin/git-hooks/pre-commit" "$fixture/bin/git-hooks/pre-commit"
cp "$ROOT/scripts/ci/check-no-hooks.sh" "$fixture/scripts/ci/check-no-hooks.sh"
cd "$fixture"
git init -q
printf '%s\n' '#!/bin/bash' 'exit 99' > tests/run-all-tests.sh
printf '%s\n' '#!/bin/bash' 'touch lint-ran' 'printf "%s\n" "$CLAUDE_PROJECT_DIR" > lint-root' 'exit "${LINT_STATUS:-0}"' > tests/ci/lint.sh
chmod +x tests/run-all-tests.sh tests/ci/lint.sh
export CLAUDE_PROJECT_DIR=/nonexistent

bash bin/git-hooks/pre-commit > output 2>&1
[[ ! -e lint-ran ]]
echo 'PASS: empty index skips lint'

printf '{"name":"ork"}\n' > manifests/ork.json
printf '%s\n' '---' 'name: demo' '---' > src/skills/demo/SKILL.md
git add src/skills/demo/SKILL.md
bash bin/git-hooks/pre-commit > output 2>&1
[[ -f lint-ran ]]
grep -Fq 'Pre-commit validation passed' output
echo 'PASS: affected paths run static lint without the full orchestrator'
[[ "$(cd "$(cat lint-root)" && pwd -P)" == "$(pwd -P)" ]]
echo 'PASS: static lint receives the current worktree instead of the inherited project root'

if LINT_STATUS=1 bash bin/git-hooks/pre-commit > output 2>&1; then
  echo 'FAIL: static lint failure accepted'
  exit 1
fi
grep -Fq "Run './tests/ci/lint.sh' for details" output
echo 'PASS: static lint failure blocks commit with the correct retry command'

mkdir -p src/hooks
printf fixture > src/hooks/example.txt
git add src/hooks/example.txt
if bash bin/git-hooks/pre-commit > output 2>&1; then
  echo 'FAIL: a staged hook file was accepted'
  exit 1
fi
grep -Fq 'tracked hook file: src/hooks/example.txt' output
echo 'PASS: a staged hook file blocks the commit (none ship since 13.0.0)'
git rm -q --cached src/hooks/example.txt src/skills/demo/SKILL.md
rm src/hooks/example.txt
rm lint-ran
printf fixture > unrelated.txt
git add unrelated.txt
bash bin/git-hooks/pre-commit > output 2>&1
[[ ! -e lint-ran ]]
echo 'PASS: unrelated paths skip lint'
