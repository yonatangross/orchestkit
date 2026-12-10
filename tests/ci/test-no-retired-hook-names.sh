#!/usr/bin/env bash
# Test: no shipped hook source claims parity with a hook that no longer exists (#3713).
#
# A comment such as "mirrors dangerous-command-blocker" is a parity claim. Once
# that hook is deleted the sentence cannot be checked, but it still tells the
# reader the check was done (.claude/rules/parity-claims.md). The 11.0 hook cut
# left such comments. This pins the retired names: a source line must not put a
# retired name next to parity wording. History ("was retired in #3835") is fine.
#
# The docs-site half of the parity rule is scanned by docs/site/__tests__/
# parity-claims.test.ts; src/ is not, so this covers the retired-name case only.
# Tests under src/hooks/src/__tests__ are excluded. To retire another hook, add
# its name below.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
RETIRED="dangerous-command-blocker auto-approve-safe-bash learning-tracker agent-browser-safety git-validator"
# parity wording: a name on the same line as one of these is a claim
PARITY='(mirror|same as|same precedent|same list|identical|in sync|lockstep|never drift|must match|shares? the|across )'
FAILED=0

for name in $RETIRED; do
  # A retired name must not exist as a hook file, or this list is wrong.
  if [ -n "$(git -C "$REPO_ROOT" ls-files "src/hooks/src/**/${name}.ts")" ]; then
    echo "FAIL: $name is listed as retired but a hook file with that name exists"
    FAILED=$((FAILED + 1))
    continue
  fi
  # git grep exits 1 when nothing matches, which is the pass case.
  if hits="$(git -C "$REPO_ROOT" grep -n -i -E -e "${PARITY}.*${name}|${name}.*${PARITY}" -- 'src/hooks/src' ':!src/hooks/src/__tests__')"; then
    echo "FAIL: parity wording next to retired hook '$name':"
    echo "$hits"
    FAILED=$((FAILED + 1))
  else
    echo "PASS: no parity claim about $name"
  fi
done

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED failure(s)"
  exit 1
fi
echo "all passed"
