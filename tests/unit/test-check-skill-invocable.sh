#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURE="$(mktemp -d "${TMPDIR:-/tmp}/ork.skill-invocable.XXXXXX")"
trap 'rm -rf "$FIXTURE"' EXIT
# A trailing slash in TMPDIR leaves "//" here, while the checker prints the
# resolved path; compare like with like.
FIXTURE="$(cd "$FIXTURE" && pwd)"

mkdir -p "$FIXTURE"/{bin,manifests,src/skills/{assess,swarm-migrate},plugins/ork/skills/{assess,swarm-migrate}}
cp "$ROOT/bin/check-skill-invocable.sh" "$FIXTURE/bin/"
cp "$ROOT/manifests/"*.json "$FIXTURE/manifests/"
for skill in assess swarm-migrate; do
    cp "$ROOT/src/skills/$skill/SKILL.md" "$FIXTURE/src/skills/$skill/"
done
for skill in assess swarm-migrate; do
    cp "$ROOT/plugins/ork/skills/$skill/SKILL.md" "$FIXTURE/plugins/ork/skills/$skill/"
done

CHECK="$FIXTURE/bin/check-skill-invocable.sh"
failures=0
pass() { printf 'PASS: %s\n' "$1"; }
fail() {
    printf 'FAIL: %s\n%s\n' "$1" "$output"
    failures=$((failures + 1))
}

if output="$(bash "$CHECK" assess)" && [[ "$output" == *"VERDICT: /ork:assess is INVOCABLE"* ]]; then
    pass "core skill reports the ork namespace"
else
    fail "core skill should be invocable as /ork:assess"
fi

built_copy="$FIXTURE/plugins/ork/skills/swarm-migrate/SKILL.md"
if output="$(bash "$CHECK" swarm-migrate)" && [[ "$output" == *"VERDICT: /ork:swarm-migrate is INVOCABLE"* && "$output" == *"$built_copy"* ]]; then
    pass "swarm-migrate reports the ork namespace and built path"
else
    fail "swarm-migrate should be invocable from its ork build"
fi

if output="$(bash "$CHECK" --all)" && [[ "$output" == *"OK: all 2 skills consistent"* ]]; then
    pass "sweep accepts the built skills"
else
    fail "sweep should accept both built skills"
fi

rm "$built_copy"
status=0
output="$(bash "$CHECK" swarm-migrate)" || status=$?
if [[ "$status" == 1 &&
    "$output" == *"FAIL [5/6] no built copy: $built_copy"* &&
    "$output" == *"VERDICT: /ork:swarm-migrate is NOT invocable"* ]]; then
    pass "a missing build reports the expected path"
else
    fail "a missing build should name the expected path and fail, got $status"
fi

printf '%s\n' '{' > "$FIXTURE/manifests/broken.json"
for probe in assess --all; do
    status=0
    output="$(bash "$CHECK" "$probe" 2>&1)" || status=$?
    if [[ "$status" == 2 &&
        "$output" == *"ERROR: could not read manifest $FIXTURE/manifests/broken.json:"* &&
        "$output" != *"VERDICT:"* && "$output" != *"DRIFT:"* ]]; then
        pass "invalid manifest is a checker error for $probe"
    else
        fail "invalid manifest should exit 2 with a manifest error for $probe, got $status"
    fi
done

[[ "$failures" == 0 ]]
