#!/usr/bin/env bash
# Fail file allocations only. Directories and earlier files must be cleaned up.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/ork-eval-files.XXXXXX")
trap 'rm -rf "$work"' EXIT
tree="$work/tests/evals"
mkdir -p "$work/bin" "$work/tmp" "$tree/skills" "$tree/scripts/lib" "$tree/plugins/ork/skills/probe"
cp "$root/scripts/run-trigger-eval.sh" "$root/scripts/run-agent-eval.sh" "$tree/scripts/"
cp "$root/scripts/lib/eval-common.sh" "$tree/scripts/lib/"
cd "$tree"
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
cat > "$work/bin/mktemp" <<'SHIM'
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
printf '#!/bin/sh\ntouch "$TMPDIR/../called"\nexit 1\n' > "$work/bin/claude"
chmod +x "$work/bin/"*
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

# Load the grading functions only. Successful calls before the injected
# failure return a valid batch or a single verdict, without using the CLI.
sed -n '/^grade_assertions_batch() {$/,/^}$/p
        /^grade_assertion() {$/,/^}$/p
        /^grade_assertion_with_reps() {$/,/^}$/p
        /^grade_eval_entry() {$/,/^}$/p' "$root/scripts/run-quality-eval.sh" > grading.sh
cat >> grading.sh <<'SHIM'
source scripts/lib/eval-common.sh
SKIP_BASELINE=false
GRADE_TIMEOUT=1
REPS=$1
run_lean() {
    if [[ $REPS == 1 ]]; then echo '[{"verdict":"PASS","reason":"ok"}]'; else echo "PASS ok"; fi
}
grade_eval_entry skills/quality.eval.yaml 0 sample baseline 1
exit 99
SHIM
printf '%s\n' 'quality_evals:' '  - assertions:' '      - name: sample' '        check: sample' > skills/quality.eval.yaml

# Isolate the ledger allocation from the live holdout comparison.
echo 'source scripts/lib/eval-common.sh' > ledger.sh
sed -n '/^    HP_LEDGER_TMP=/p' "$root/scripts/run-skill-eval.sh" >> ledger.sh
echo 'exit 99' >> ledger.sh

expect_stop() {
    : > "$work/count"
    local rc=0 expected=$1
    shift
    bash "$@" > log 2>&1 || rc=$?
    if [[ $rc != "$expected" || -e "$work/called" || $(wc -l < "$work/count") -ne $FAIL_AT ]] ||
       [[ -e results/skills/probe.trigger.json || -e results/agents/probe.quality.json ]] ||
       grep -q 'No such file or directory' log || ! grep -q 'allocation failed' log || [[ -n $(ls -A "$TMPDIR") ]]; then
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
# Batch and repeated grading, on both the skill and baseline sides.
for FAIL_AT in 1 2; do expect_stop 1 grading.sh 1; done
for FAIL_AT in 1 3; do expect_stop 1 grading.sh 2; done
export FAIL_AT=1
expect_stop 1 ledger.sh
expect_stop 1 scripts/run-agent-eval.sh probe --grade-only
expect_stop 1 scripts/run-agent-eval.sh probe --grade-only --reps 2
expect_stop 1 -c 'source scripts/lib/eval-common.sh; ORK_SKIP_PLUGIN_ERROR_CHECK=0 preflight_check_plugin_errors; exit 99'
for EVAL_MAX_PARALLEL in 2 1; do
    if [[ $EVAL_MAX_PARALLEL == 1 ]]; then
        printf '%s\n' '  - prompt: must not run' '    should_trigger: false' >> skills/probe.eval.yaml
    fi
    export EVAL_MAX_PARALLEL
    expect_stop 3 scripts/run-trigger-eval.sh probe --reps 1 --force
done
echo "PASS: generation, grading, ledger, preflight and trigger workers stop before scoring"
