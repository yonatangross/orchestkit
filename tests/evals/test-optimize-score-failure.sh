#!/usr/bin/env bash
# Exercise the real optimizer with a private skill, a stub runner and no model.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/ork-score.XXXXXX")
trap 'rm -rf "$work"' EXIT
tree="$work/tests/evals"
mkdir -p "$tree/scripts/lib" "$tree/skills" "$work/src/skills/probe" "$work/bin"
cp "$root/scripts/optimize-description.sh" "$tree/scripts/"
cp "$root/scripts/lib/eval-common.sh" "$tree/scripts/lib/"
printf '%s\n' '---' 'description: original' 'user-invocable: true' '---' > "$work/src/skills/probe/SKILL.md"
printf '%s\n' 'id: probe' 'trigger_evals:' '  - should_trigger: true' '  - should_trigger: false' > "$tree/skills/probe.eval.yaml"
cat > "$tree/scripts/run-trigger-eval.sh" <<'RUNNER'
score="$(dirname "$0")/../results/skills/probe.trigger.json"
case "$MODE" in
    no-output) exit 0 ;;
    stdout) echo "stub: missing input"; exit 1 ;;
    bad-metric) echo '{"precision":"unknown","recall":0,"results":[{}]}' > "$score"; exit 0 ;;
    directory) echo "stub: mktemp directory failed" >&2; exit 1 ;;
    signal) echo "stub: interrupted" >&2; kill -TERM "$$" ;;
    malformed) echo '{}' > "$score"; exit 0 ;;
    empty) echo '{"precision":0,"recall":0,"results":[]}' > "$score"; exit 1 ;;
esac
# Simulate a cache hit if the caller forgot to request a measurement.
if [[ $MODE == cached ]]; then
    [[ " $* " == *" --force "* ]] || exit 0
    MODE=0
fi
echo '{"precision":20,"recall":30,"results":[{"prompt":"probe","verdict":"MISS"}]}' > "$score"
if [[ $MODE != 0 ]]; then echo "stub: runner status $MODE" >&2; fi
exit "$MODE"
RUNNER
export MODE=0
printf '#!/bin/sh\necho revised\n' > "$work/bin/claude"
REAL_MKTEMP="$(command -v mktemp)"
export REAL_MKTEMP
cat > "$work/bin/mktemp" <<'SHIM'
#!/bin/bash
if [[ "$*" == *ork-opt-skill-* ]]; then
    echo attempt >> "$TMPDIR/count"
    if [[ $(wc -l < "$TMPDIR/count") -eq "$FAIL_AT" ]]; then
        echo denied >&2
        exit 1
    fi
fi
exec "$REAL_MKTEMP" "$@"
SHIM
chmod +x "$work/bin/"*
export TMPDIR="$work" PATH="$work/bin:$PATH"
mkdir -p "$tree/results/skills"
for FAIL_AT in 1 2 3 0; do
    export FAIL_AT
    : > "$work/count"
    args=(probe)
    if [[ $FAIL_AT == 2 ]]; then args=(--all); fi
    rc=0
    bash "$tree/scripts/optimize-description.sh" "${args[@]}" --max-iter 1 > "$work/log" 2>&1 || rc=$?
    if [[ $FAIL_AT == 0 ]]; then
        [[ $rc == 0 ]]
        grep -q 'OPTIMIZATION COMPLETE' "$work/log"
        [[ $(wc -l < "$work/count") -eq 3 ]]
    elif ! grep -q denied "$work/log" || [[ $rc == 0 ]] || grep -q 'OPTIMIZATION COMPLETE' "$work/log" || [[ $(wc -l < "$work/count") -ne $FAIL_AT ]]; then
        cat "$work/log"
        echo "FAIL: optimizer did not stop at score $FAIL_AT"
        exit 1
    fi
done
# Re-seed a valid old score before every failure. Even an inconclusive runner
# can write a new file, so checking only for file existence is insufficient.
failed=0
for MODE in directory stdout no-output malformed bad-metric empty 2 3 126 127 signal 1 cached; do
    echo '{"precision":99,"recall":99,"results":[{"prompt":"old","verdict":"MISS"}]}' > "$tree/results/skills/probe.trigger.json"
    : > "$work/count"
    rc=0
    bash "$tree/scripts/optimize-description.sh" probe --max-iter 1 > "$work/log" 2>&1 || rc=$?
    if [[ $MODE == 1 || $MODE == cached ]]; then
        # A measured miss still provides useful feedback.
        if [[ $rc == 0 ]] && grep -q '50.*(baseline)' "$work/log"; then continue; fi
    elif [[ $rc == 1 && $(wc -l < "$work/count") -eq 1 ]] && ! grep -Eq 'P[+]R =|OPTIMIZATION COMPLETE' "$work/log"; then
        case "$MODE" in
            no-output|malformed|bad-metric|empty) continue ;;
            *) if grep -q 'stub:' "$work/log"; then continue; fi ;;
        esac
    fi
    echo "FAIL: incorrect optimizer result for $MODE"
    failed=1
done
[[ $failed == 0 ]] || exit 1
echo "PASS: failed allocations and unmeasured runs stop optimization, fresh passes and misses score"
