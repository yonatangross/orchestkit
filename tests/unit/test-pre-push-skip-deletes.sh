#!/bin/bash
# Pre-push hook: a push that only DELETES refs runs no validation.
#
# git feeds pre-push one line per ref: <local ref> <local sha> <remote ref> <remote sha>.
# For a delete (`git push origin --delete <branch>`) the local sha is 40 zeros. There is
# nothing to build or test, but the hook ran the full gate, so a delete failed in a checkout
# without node_modules ("node_modules is missing").
#
# The hook is run inside an empty temp repo, so it can never reach the real build: a delete
# line must exit 0 with the skip message; a normal line must NOT print it and must begin the
# validations (it then stops early on the missing version-skip script, which is fine here).

set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
export HQ_CI_ONLY=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$(cd "${SCRIPT_DIR}/../.." && pwd)/bin/git-hooks/pre-push"
ZERO=0000000000000000000000000000000000000000
SHA=1111111111111111111111111111111111111111

PASS=0
FAIL=0
ok() { echo "  ok   $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL $1"; FAIL=$((FAIL + 1)); }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-prepush-del.XXXXXX")" || exit 1
trap 'rm -rf "$WORK"' EXIT
git init -q "$WORK/repo" || { echo "git init failed"; exit 1; }

# run_hook <stdin text>: prints the hook output, sets RC
run_hook() {
  OUT=$(cd "$WORK/repo" && printf '%s' "$1" | bash "$HOOK" origin https://example.invalid/x.git 2>&1)
  RC=$?
}

echo "pre-push: delete-only pushes"

run_hook "(delete) $ZERO refs/heads/old $SHA
"
if [[ $RC -eq 0 ]]; then ok "a delete-only push exits 0"; else bad "a delete-only push exited $RC: $(echo "$OUT" | tail -2)"; fi
if echo "$OUT" | grep -q 'only deletes refs'; then ok "a delete-only push says it skipped validation"; else bad "no skip message for a delete-only push: $(echo "$OUT" | head -3)"; fi
if echo "$OUT" | grep -q 'Running pre-push validations'; then bad "a delete-only push started the validations"; else ok "a delete-only push starts no validation"; fi

run_hook "(delete) $ZERO refs/heads/a $SHA
(delete) $ZERO refs/tags/b $SHA
"
if [[ $RC -eq 0 ]] && echo "$OUT" | grep -q 'only deletes refs'; then ok "two deletes in one push are skipped"; else bad "two deletes not skipped (rc $RC)"; fi

echo "pre-push: everything else still validates"

run_hook "refs/heads/feat/x $SHA refs/heads/feat/x $ZERO
"
if echo "$OUT" | grep -q 'only deletes refs'; then bad "a normal push was treated as a delete"; else ok "a normal push is not skipped"; fi
if echo "$OUT" | grep -q 'Running pre-push validations for branch: feat/x'; then ok "a normal push starts the validations on its branch"; else bad "a normal push did not start the validations: $(echo "$OUT" | head -3)"; fi

run_hook "(delete) $ZERO refs/heads/old $SHA
refs/heads/feat/y $SHA refs/heads/feat/y $ZERO
"
if echo "$OUT" | grep -q 'only deletes refs'; then bad "a mixed push was skipped whole"; else ok "a mixed push is not skipped"; fi
if echo "$OUT" | grep -q 'Running pre-push validations for branch: feat/y'; then ok "a mixed push validates the branch being pushed, not the deleted one"; else bad "a mixed push resolved the wrong branch: $(echo "$OUT" | head -3)"; fi

echo ""
echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
