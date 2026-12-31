#!/usr/bin/env bash
# Test: no bare `mktemp` survives on the CI-executed surface.
#
# Why (the #3564 class, fifth sighting):
#
# `mktemp` called with NO TEMPLATE writes to the system temp dir and — on macOS —
# IGNORES $TMPDIR entirely. When that write is denied the call dies, and under
# `set -e` it takes the whole script with it. Today that produced, in four
# separate files: a silently zeroed hook subcount reported as false drift, a test
# runner that killed every commit before running a test, and an eval suite
# reporting 5 failures that were not failures.
#
# The repair is the TEMPLATE, not the directory: `mktemp "${TMPDIR:-/tmp}/x.XXXXXX"`
# honours TMPDIR, a bare `mktemp` cannot. This is why `TMPDIR=/unwritable` looks
# like it disproves the bug — it changes nothing for a bare call.
#
# This gate exists because the previous two sweeps of this class each MISSED
# most of the surface and reported success:
#   - #3550 swept `.github/` only, so bin/ci-setup.sh kept hanging jobs
#   - a `git grep -E '\s'` scan silently matched nothing useful, because ERE has
#     no \s, so a 76-file surface was measured as 30
# A gate that scans the whole tree in one dialect is the only thing that can
# claim coverage.

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "=== Bare mktemp Test ==="
echo ""

FAILED=0
HITS=$(cd "$REPO_ROOT" && git ls-files -z tests bin scripts .github src skills | python3 -c '
import sys, re, pathlib
# One dialect, one scan. $(mktemp) / `mktemp` / $(mktemp -d), comments excluded.
BARE = re.compile(r"(\$\(|\`)\s*mktemp(\s+-d)?\s*(\)|\`)")
# A failed substitution hands cd an empty string, which Bash can accept.
NESTED = re.compile(r"\b(?:cd|pushd)\s+(?:-[A-Za-z-]+\s+)*\"?(?:\$\(|`)\s*mktemp\b")
# A declaration builtin returns its own status, hiding allocation failure.
MASKED = re.compile(r"\b(?:local|export|readonly|declare|typeset)\s+(?:[-+][A-Za-z-]+\s+)*\w+=\"?(?:\$\(|`)\s*mktemp\b")
# Bash 3.2 can accept cd "" and return the caller directory from pwd.
ALLOC = re.compile(r"^\s*(\w+)=\"?(?:\$\(|`)[ \t]*mktemp\s+-d\b")
STOP = re.compile(r"\|\|\s*(?:exit|return)\s+[1-9]\d*\s*(?:#.*)?$")
RESOLVE = re.compile(r"\bcd\s+(?:-[A-Za-z-]+\s+)*\"?\$(?:\{(\w+)(?::\?)?\}|(\w+))\"?\s*&&\s*pwd\b")
for f in sys.stdin.read().split("\0"):
    if not f:
        continue
    p = pathlib.Path(f)
    if p.parts[0] in ("src", "skills") and p.suffix != ".sh":
        continue
    if not p.is_file():
        continue
    try:
        text = p.read_text()
    except Exception:
        continue
    pending = {}
    for i, line in enumerate(text.split("\n"), 1):
        if line.lstrip().startswith("#"):
            continue
        if BARE.search(line) or NESTED.search(line) or MASKED.search(line):
            print(f"{f}:{i}: unsafe mktemp")
        allocation = ALLOC.match(line)
        if allocation:
            name = allocation[1]
            pending.pop(name, None)
            if not STOP.search(line):
                pending[name] = i
                if f == "tests/fixtures/git-isolate.sh":
                    print(f"{f}:{i}: stop on failed git fixture allocation")
        for use in RESOLVE.finditer(line):
            name = use[1] or use[2]
            if name in pending:
                print(f"{f}:{pending.pop(name)}: stop on failed mktemp before cd at {i}")
')

# Zero files listed is an empty index or a wrong cwd, and it is byte-identical
# to a clean scan (gate-fault-arm audit 2026-09-06: an offender on disk in an
# unindexed bin/ printed PASS). The surface is hundreds of files at HEAD.
SCANNED=$(cd "$REPO_ROOT" && git ls-files tests bin scripts .github | awk 'NF{n++} END{print n+0}')
if [ "$SCANNED" -lt 50 ]; then
    echo "  FAIL: git ls-files listed only $SCANNED file(s) under tests bin scripts .github; the scan did not cover the surface"
    FAILED=1
elif [ -z "$HITS" ]; then
    echo "  PASS: no bare or unsafe mktemp ($SCANNED CI files plus source scripts)"
else
    while IFS= read -r h; do
        [ -n "$h" ] || continue
        echo "  FAIL: $h"
        FAILED=1
    done <<< "$HITS"
fi

echo ""
if [ "$FAILED" -ne 0 ]; then
    echo "RESULT: FAIL"
    echo ""
    echo 'Assign mktemp separately with a template. Stop on failure before cd or cleanup.'
    echo '    tmp=$(mktemp "${TMPDIR:-/tmp}/ork.XXXXXX")'
    echo '    dir=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1'
    exit 1
fi

echo "RESULT: PASS"
exit 0
