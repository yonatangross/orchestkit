#!/bin/bash
# test-hooks-unit.sh under a relative TMPDIR (#5880 review).
#
# The hook unit test builds the bundles into its temp dir from src/hooks. A
# relative TMPDIR used to resolve a second time from there, so the bundles
# landed in src/hooks/<TMPDIR>, the runner silently loaded the committed
# bundles instead, and the cleanup trap left the build behind. This runs it
# from a scratch dir with a relative TMPDIR and asserts that it passes, that
# every hook run loaded the temp build (test-hooks-unit.sh fails a run that
# did not), and that no file is left in either place.
#
# Usage: ./test-hooks-unit-relative-tmpdir.sh
# Exit codes: 0 = pass, 1 = failure

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
HOOKS_DIR="$PROJECT_ROOT/src/hooks"

SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/ork-reltmp.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT
# A name nothing else uses, so a leftover under src/hooks can only come from this run.
REL="reltmp-$$"
mkdir "$SCRATCH/$REL"

FAILED=0
ok() { echo "  PASS $1"; }
bad() { echo "  FAIL $1"; FAILED=$((FAILED + 1)); }

echo "test-hooks-unit.sh with TMPDIR=$REL (relative)"
rc=0
out=$(cd "$SCRATCH" && TMPDIR="$REL" bash "$SCRIPT_DIR/test-hooks-unit.sh" 2>&1) || rc=$?
if [[ $rc -eq 0 ]]; then ok "exits 0"; else bad "exits $rc"; printf '%s\n' "$out" | tail -20; fi
if grep -q "Results: [0-9]* passed, 0 failed" <<<"$out"; then ok "reports 0 failed"; else bad "no '0 failed' summary"; fi

leftover=$(find "$SCRATCH/$REL" -mindepth 1 | head -5)
if [[ -z "$leftover" ]]; then ok "nothing left in the relative TMPDIR"; else bad "left behind: $leftover"; fi
if [[ ! -e "$HOOKS_DIR/$REL" ]]; then ok "nothing written under src/hooks"; else bad "wrote $HOOKS_DIR/$REL"; rm -rf "${HOOKS_DIR:?}/$REL"; fi

[[ $FAILED -eq 0 ]]
