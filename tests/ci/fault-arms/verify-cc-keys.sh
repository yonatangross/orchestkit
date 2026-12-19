#!/usr/bin/env bash
set -uo pipefail
REPO="${REPO:?set by the fault-arms runner}"
H="${H:?set by the fault-arms runner}"
FIX="$H/fixtures/verify-cc-keys"

# `npm run verify:cc-keys` (scripts/derive-cc-output-keys.mjs --check) judges
# the generated allow-list against what CC ships. spec/cc-output-keys.spec.yml
# is the declared source of truth that module is hand-mirrored from (EPIC B
# residue, #3307). control: spec present. fault: spec emptied. fault2: spec
# missing. Measured 2026-09-06 before the guard: all three exited 0, because
# --check never opened the spec at all.
#
# The evidence is the committed synthetic SDK fixture (the default source since
# CC 2.1.351 ships its CLI as bytecode), paired with the synthetic module it
# declares exactly, so the comparison is satisfied and only the spec input
# varies between arms. ci.yml installs no CC and fetches no SDK; a control arm
# that depended on either is the "passed with nothing to compare" shape this
# arm exists to rule out. tests/unit/test-derive-cc-output-keys-sdk.sh covers
# the comparison itself, and test-derive-cc-output-keys-hook-event-name.sh the
# binary source.

SDK_FIX="$REPO/tests/fixtures/cc-probe-sdk"
rm -rf "$FIX"
mkdir -p "$FIX/tree/scripts/lib" "$FIX/tree/src/hooks/bin" "$FIX/tree/spec" "$FIX/home"
cp "$REPO/scripts/derive-cc-output-keys.mjs" "$FIX/tree/scripts/"
cp "$REPO/scripts/lib/cc-sdk-hook-output.mjs" "$FIX/tree/scripts/lib/"
cp "$SDK_FIX/generated.mjs" "$FIX/tree/src/hooks/bin/cc-output-keys.generated.mjs"
cp "$REPO/spec/cc-output-keys.spec.yml" "$FIX/tree/spec/"

run_check() {
    ( cd "$FIX/tree" && HOME="$FIX/home" \
        CC_OUTPUT_KEYS_SDK_DIR="$SDK_FIX/sdk-clean" CC_OUTPUT_KEYS_CLI_VERSION=2.1.900 \
        node scripts/derive-cc-output-keys.mjs --check ) >&2
}

run_check; control_rc=$?

: > "$FIX/tree/spec/cc-output-keys.spec.yml"
run_check; fault_rc=$?

rm -f "$FIX/tree/spec/cc-output-keys.spec.yml"
run_check; fault2_rc=$?

printf 'RESULT gate=%s control=%s fault=%s fault2=%s\n' "verify-cc-keys" "$control_rc" "$fault_rc" "$fault2_rc"
