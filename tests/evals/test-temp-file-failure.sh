#!/usr/bin/env bash
# Fail file allocations only. Directories and earlier files must be cleaned up.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/ork-eval-files.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/tmp" "$work/skills" "$work/scripts/lib" "$work/plugins/ork/skills/probe"
cp "$root/scripts/run-trigger-eval.sh" "$root/scripts/run-agent-eval.sh" "$work/scripts/"
cp "$root/scripts/lib/eval-common.sh" "$work/scripts/lib/"
cd "$work"
printf '%s\n' 'name: probe' 'description: sample' 'user-invocable: true' > plugins/ork/skills/probe/SKILL.md
printf '%s\n' 'id: probe' 'trigger_evals:' '  - prompt: sample' '    should_trigger: true' > skills/probe.eval.yaml
mkdir -p agents results/agents
cat > agents/probe.eval.yaml <<'YAML'
id: probe
agent_evals:
  - prompt: sample
    assertions:
      - name: sample
        check: sample
YAML
printf '%s\n' '{"result":"sample"}' > results/agents/probe.eval0.output.json
export REAL_MKTEMP="$(command -v mktemp)" TMPDIR="$work/tmp"
cat > bin/mktemp <<'SHIM'
#!/bin/bash
if [[ "$1" != -d ]]; then
    echo attempt >> "$TMPDIR/../count"
    if [[ $(wc -l < "$TMPDIR/../count") -eq "$FAIL_AT" ]]; then
        echo "allocation failed" >&2
        exit 1
    fi
fi
exec "$REAL_MKTEMP" "$@"
SHIM
printf '#!/bin/sh\ntouch "$TMPDIR/../called"\nexit 1\n' > bin/claude
chmod +x bin/*
export PATH="$work/bin:$PATH"

# Exercise generation without running the quality runner's top-level CLI.
sed -n '/^run_eval_entry() {$/,/^}$/p' "$root/scripts/run-quality-eval.sh" > entry.sh
cat > generation.sh <<'SHIM'
source scripts/lib/eval-common.sh
source entry.sh
FORCE_SKILL=false
SKIP_BASELINE=true
run_with_skill() { claude; }
run_eval_entry sample ""
SHIM

expect_stop() {
    : > count
    local rc=0 expected=$1
    shift
    bash "$@" > log 2>&1 || rc=$?
    if [[ $rc != "$expected" || -e called || $(wc -l < count) -ne $FAIL_AT ]] ||
       [[ -e results/skills/probe.trigger.json || -e results/agents/probe.quality.json ]] ||
       grep -q 'No such file or directory' log || ! grep -q 'allocation failed' log || [[ -n $(ls -A tmp) ]]; then
        cat log
        echo "FAIL: $1 did not stop cleanly at allocation $FAIL_AT"
        exit 1
    fi
}

for FAIL_AT in 1 2 3; do
    export FAIL_AT
    expect_stop 1 generation.sh
done
for FAIL_AT in 1 2; do
    expect_stop 1 scripts/run-agent-eval.sh probe
done
export FAIL_AT=1
expect_stop 1 scripts/run-agent-eval.sh probe --grade-only
expect_stop 1 scripts/run-agent-eval.sh probe --grade-only --reps 2
expect_stop 1 -c 'source scripts/lib/eval-common.sh; ORK_SKIP_PLUGIN_ERROR_CHECK=0 preflight_check_plugin_errors; exit 99'
for EVAL_MAX_PARALLEL in 1 2; do
    export EVAL_MAX_PARALLEL
    expect_stop 3 scripts/run-trigger-eval.sh probe --reps 1 --force
done
echo "PASS: generation, agent grading, preflight and both trigger wait paths stop before scoring"
