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
printf 'exit 0\n' > "$tree/scripts/run-trigger-eval.sh"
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
printf '%s\n' '{"results":[{"prompt":"probe","verdict":"MISS"}]}' > "$tree/results/skills/probe.trigger.json"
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
# A worker allocation failure must not reuse the score already on disk.
printf 'exit 3\n' > "$tree/scripts/run-trigger-eval.sh"
: > "$work/count"
rc=0
bash "$tree/scripts/optimize-description.sh" probe --max-iter 1 > "$work/log" 2>&1 || rc=$?
if [[ $rc != 1 || $(wc -l < "$work/count") -ne 1 ]] || grep -q 'OPTIMIZATION COMPLETE' "$work/log"; then
    echo "FAIL: optimizer continued after trigger worker failure"
    exit 1
fi
echo "PASS: failed baseline, iteration and test scores stop optimization, successful scores complete"
