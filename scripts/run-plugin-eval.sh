#!/usr/bin/env bash
# Run the `claude plugin eval` suite for the ork plugin.
#
# Why this wrapper exists:
#   1. `claude plugin eval` reads cases from a directory BELOW the plugin root,
#      but scripts/build-plugins.sh wipes plugins/ wholesale on every build, so
#      plugins/ork/evals cannot be the cases' tracked home. The tracked home is
#      evals/ at the repo root; this script stages it into the plugin.
#   2. The HTML report is published to claude.ai by DEFAULT. Every run here
#      passes --no-publish. Do not remove that flag.
#   3. Results are written outside plugins/ so a later build does not delete them.
#   4. The tool reports a delta even when the skill never loaded. Traces are kept
#      in evals/results/<ts>/traces, and the summariser runs
#      scripts/eval/check-skill-loaded.mjs before it prints any score. Exit 3 = a
#      skill did not load, 4 = not measured (both: no score, INVALID file beside
#      the raw report), 5 = a skill never fired in its should-trigger set.
#      The tool's own output goes to traces/tool.log: it prints scores and plugin
#      errors before the check can run, and CI logs are public.
#      Interrupting a run leaves its /tmp/e-* sandboxes behind (--keep-temp).
#
# Sizing the ceiling, measured on the 2026-09-12 pilot rather than guessed:
#   a with-plugin run costs $0.31 to $0.54, a baseline run $0.07 to $0.11, and
#   judging is about 2% of spend. So 9 cases x 1 run x 2 arms is roughly $4, and
#   9 cases x 3 runs x 2 arms is roughly $13 to $15. The default $3 ceiling will
#   TRUNCATE a full 9-case pilot; pass --max-cost-usd 6 to let it finish.
#
# Usage:
#   bash scripts/run-plugin-eval.sh --max-cost-usd 6   # pilot: 1 run per case
#   bash scripts/run-plugin-eval.sh                 # pilot: 1 run per case, $3 ceiling
#   bash scripts/run-plugin-eval.sh --runs 3 --max-cost-usd 10
#   bash scripts/run-plugin-eval.sh --case '2*'     # one skill's cases only
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

SRC_EVALS="$REPO_ROOT/evals"
PLUGIN_DIR="$REPO_ROOT/plugins/ork"
STAGED="$PLUGIN_DIR/evals"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="$REPO_ROOT/evals/results/$STAMP"

RUNS=1
MAX_COST=3
# Pinned so a delta describes a known pair. The judge must never be the agent
# model (self-preference). Judging is ~2% of spend, so the bigger judge is
# cheap. A sonnet agent can overstate the delta for users on a stronger model;
# the docs say so. Flip with --model / --judge-model.
AGENT_MODEL=claude-sonnet-5-6
# Keep the judge on Opus 5.5 so scores remain comparable with stored baselines.
JUDGE_MODEL=claude-opus-5-5
EXTRA=()

while [ $# -gt 0 ]; do
  case "$1" in
    --runs) RUNS="$2"; shift 2 ;;
    --max-cost-usd) MAX_COST="$2"; shift 2 ;;
    --judge-model) JUDGE_MODEL="$2"; shift 2 ;;
    --model) AGENT_MODEL="$2"; shift 2 ;;
    *) EXTRA+=("$1"); shift ;;
  esac
done

if [ ! -d "$SRC_EVALS" ]; then
  echo "no eval cases at $SRC_EVALS" >&2; exit 1
fi
if [ ! -f "$PLUGIN_DIR/plugin.json" ]; then
  echo "plugins/ork is not built. Run: npm run build" >&2; exit 1
fi
# Presence gate only (orchestkit#4461 / #4466 HOLD): agent turns stay on Max
# OAuth (CLAUDE_CODE_OAUTH_TOKEN). Do NOT export ORK_EVALS_API_KEY into
# ANTHROPIC_API_KEY; that leak path billed the evals key for agent turns.
# Offline SDK rejudge reads ORK_EVALS_API_KEY via its own client.
if [ -z "${ORK_EVALS_API_KEY:-}" ]; then
  echo "paid plugin eval requires ORK_EVALS_API_KEY (dedicated, spend-capped)." >&2
  echo "Refusing to fall back to ANTHROPIC_API_KEY." >&2
  echo "Agent turns use Max OAuth; the key is not exported into this process." >&2
  exit 1
fi
# A key already in the shell would bill agent turns to the API (the run inherits
# ANTHROPIC_*), and CLAUDE_CODE_SIMPLE starts bare mode, which loads no plugin.
# The evals key has done its job at the gate above.
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_SIMPLE ORK_EVALS_API_KEY

# Stage the tracked cases into the plugin. results/ never goes in.
rm -rf "$STAGED"
mkdir -p "$STAGED"
tar -cf - -C "$SRC_EVALS" --exclude results . | tar -xf - -C "$STAGED"

mkdir -p "$OUT_DIR/traces"
echo "cases:   $SRC_EVALS  ->  $STAGED"
echo "results: $OUT_DIR   tool log: $OUT_DIR/traces/tool.log"
echo "runs:    $RUNS   ceiling: \$$MAX_COST   agent: $AGENT_MODEL   judge: $JUDGE_MODEL"
echo
# The tool's run.json never records the agent model. Write it ourselves.
printf 'agent_model=%s\njudge_model=%s\nclaude_version=%s\nstarted=%s\n' \
  "$AGENT_MODEL" "$JUDGE_MODEL" "$(claude --version 2>/dev/null | head -1)" "$STAMP" > "$OUT_DIR/models.txt"

set +e
claude plugin eval "$PLUGIN_DIR" \
  --ablation with-without \
  --runs "$RUNS" \
  --model "$AGENT_MODEL" \
  --judge-model "$JUDGE_MODEL" \
  --threshold 0 \
  --max-cost-usd "$MAX_COST" \
  --no-scaffold \
  --no-publish \
  --trust-plugin \
  --keep-temp \
  --output-dir "$OUT_DIR" \
  --json "$OUT_DIR/run.json" \
  "${EXTRA[@]}" > "$OUT_DIR/traces/tool.log" 2>&1
RC=$?
set -e

# Keep the staged copy out of the built plugin so `npm run build` diffs stay clean.
rm -rf "$STAGED"

echo
# --threshold 0 means the tool never fails on absolute score; the gate is the
# summariser's exit code (delta-based, noise-floor aware, refuses on partial).
echo "tool exit code: $RC   (2 = cost ceiling hit, partial results)"
echo
# --keep-temp is only here for the traces: keep those, delete the sandboxes.
node "$REPO_ROOT/scripts/eval/keep-eval-traces.mjs" "$OUT_DIR" || true  # no run.json: the load check exits 4
SUM=0
node "$REPO_ROOT/scripts/summarise-eval-run.mjs" "$REPO_ROOT/evals/results" | tee "$OUT_DIR/summary.md" || SUM=$?
if [ "$SUM" -ne 0 ]; then RC=$SUM; fi
if [ "$SUM" -eq 3 ] || [ "$SUM" -eq 4 ]; then
  echo "load check exit $SUM: the scores in run.json and report.html are not a result" > "$OUT_DIR/INVALID"
fi
echo "raw report: $OUT_DIR"
exit $RC
