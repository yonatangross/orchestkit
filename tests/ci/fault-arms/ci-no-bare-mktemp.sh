#!/usr/bin/env bash
set -uo pipefail
REPO="${REPO:?set by the fault-arms runner}"
H="${H:?set by the fault-arms runner}"
FIX="$H/fixtures/ci-no-bare-mktemp"

( cd "$REPO" && bash tests/ci/test-no-bare-mktemp.sh ) >&2
control_rc=$?

# fault: a git repo whose INDEX is empty. `git ls-files tests bin scripts .github`
# returns nothing, so zero files are scanned and the gate reports PASS.
# A real offender is planted on disk to prove the scan is what went blind.
mkdir -p "$FIX/tests/ci" "$FIX/bin"
cp "$REPO/tests/ci/test-no-bare-mktemp.sh" "$FIX/tests/ci/"
printf '#!/bin/bash\nd=$(mkte''mp -d)\necho "$d"\n' > "$FIX/bin/offender.sh"
git -C "$FIX" init -q
bash "$FIX/tests/ci/test-no-bare-mktemp.sh" >&2
fault_rc=$?

# fault2: a nonempty index still below the minimum CI surface.
mkdir -p "$FIX/f2/tests/ci" "$FIX/f2/src"
cp "$REPO/tests/ci/test-no-bare-mktemp.sh" "$FIX/f2/tests/ci/"
printf '#!/bin/bash\nd=$(mkte''mp -d)\necho "$d"\n' > "$FIX/f2/src/offender.sh"
git -C "$FIX/f2" init -q
git -C "$FIX/f2" add -A >/dev/null 2>&1
bash "$FIX/f2/tests/ci/test-no-bare-mktemp.sh" >&2
fault2_rc=$?

# Clear the minimum count with an indexed, clean control. Only scan the
# offending text. Never execute it.
mkdir -p "$FIX/f2/bin"
touch "$FIX/f2/bin"/padding{1..50}
probe="$FIX/f2/bin/probe.sh"
printf '%s\n' 'dir=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")' 'dir=$(cd "$dir" && pwd -P)' > "$probe"
git -C "$FIX/f2" add bin
gate() { bash "$FIX/f2/tests/ci/test-no-bare-mktemp.sh" >&2; }
# The original src offender is now in scope.
gate
fault3_rc=$?
: > "$FIX/f2/src/offender.sh"
gate
if [[ $? != 1 ]]; then
    echo "Expected an unguarded allocation before cd to fail" >&2
    exit 1
fi
printf '%s\n' 'dir=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX") || exit 1' 'dir=$(cd "$dir" && pwd -P)' > "$probe"
gate
split_rc=$?
printf '%s\n' 'dir="$(cd "$(mkte''mp -d "${TMPDIR:-/tmp}/ork.XXXXXX")" && pwd -P)"' > "$probe"
gate
fault4_rc=$?
printf '%s\n' 'local dir=$(mkte''mp -d "${TMPDIR:-/tmp}/ork.XXXXXX")' > "$probe"
gate
fault5_rc=$?

# Split the command name so this fixture is itself safe to scan.
for prefix in 'cd -P "' 'pushd "' 'local -r x=' 'typeset x='; do
    suffix=""
    case "$prefix" in *'"') suffix='"' ;; esac
    printf '%s$(mkte''mp -d "${TMPDIR:-/tmp}/ork.XXXXXX")%s\n' "$prefix" "$suffix" > "$probe"
    gate
    variants+=("$?")
done

printf 'RESULT gate=ci-no-bare-mktemp control=%s fault=%s fault2=%s fault3=%s split_control=%s fault4=%s fault5=%s fault6=%s fault7=%s fault8=%s fault9=%s\n' \
  "$control_rc" "$fault_rc" "$fault2_rc" "$fault3_rc" "$split_rc" "$fault4_rc" "$fault5_rc" "${variants[@]}"
