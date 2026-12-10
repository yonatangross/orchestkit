#!/usr/bin/env bash
# Runs the assess decision-mode tests (tests/skills/decision, pytest) and a mutation run.
# Needs python3 with pytest and jsonschema. When either is missing it installs them for
# the user, and fails loudly if that does not work: a skipped run would read as a pass.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TESTS="$ROOT/tests/skills/decision"
SRC="$ROOT/src/skills/assess/scripts/decision"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/decision-mode.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# Optional first argument: the python to use (a venv that already has pytest and jsonschema).
PY="${1:-${PYTHON:-python3}}"
if ! IMPORT_OUT="$("$PY" -c 'import pytest, jsonschema' 2>&1)"; then
  echo "missing a python module (${IMPORT_OUT##*$'\n'}), installing pytest and jsonschema for $PY"
  "$PY" -m pip install --user --break-system-packages --quiet pytest jsonschema
  "$PY" -c 'import pytest, jsonschema'
fi

echo "== decision mode tests"
"$PY" -m pytest -q --no-header -p no:cacheprovider "$TESTS"

# Mutation: let the router resolve outside docs/playgrounds. The router tests must go red.
echo "== mutation run (router escapes docs/playgrounds)"
MUT_SRC="$TMP/src/skills/assess/scripts/decision"
mkdir -p "$TMP/src/skills/assess/scripts" "$TMP/tests/skills"
cp -R "$SRC" "$MUT_SRC"
cp -R "$TESTS" "$TMP/tests/skills/decision"
"$PY" - "$MUT_SRC/router.py" <<'PY'
import sys
p = sys.argv[1]
s = open(p).read()
anchor = 'return repo / "docs" / "playgrounds" / category / slug'
assert anchor in s, "mutation anchor missing"
open(p, "w").write(s.replace(anchor, 'return repo / category / slug'))
PY
set +e
"$PY" -m pytest -q --no-header -p no:cacheprovider "$TMP/tests/skills/decision/test_router.py" >"$TMP/mutant.out" 2>&1
RC=$?
set -e
if [ "$RC" -eq 0 ]; then
  echo "FAIL: the mutant router passed the tests, so they cannot go red"
  cat "$TMP/mutant.out"
  exit 1
fi
echo "ok: mutant router fails the router tests (exit $RC)"
