#!/usr/bin/env bash
# GICU-lite wiring: the heavy-gate scope decision, the fail-closed consumers in
# ci.yml, the one fan-in, and the weekly release train.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCOPE="$ROOT/scripts/ci/heavy-scope.sh"
CI="$ROOT/.github/workflows/ci.yml"
WEEKLY="$ROOT/.github/workflows/weekly-release.yml"
RP="$ROOT/.github/workflows/release-please.yml"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }

# scope <event> <head ref> <file>  ->  "deps hooks full"
scope() {
  printf '%s\n' "$3" > "$TMP/files"
  EVENT_NAME="$1" HEAD_REF="$2" HEAVY_SCOPE_FILES="$TMP/files" bash "$SCOPE" \
    | sed 's/^[a-z]*=//' | tr '\n' ' ' | sed 's/ $//'
}
expect() {
  local want="$1" label="$2" got
  got="$(scope "$3" "$4" "$5")"
  if [[ "$got" == "$want" ]]; then ok "$label"; else bad "$label (want '$want', got '$got')"; fi
}
has() {
  if grep -qF -- "$2" "$1"; then ok "$3"; else bad "$3"; fi
}

echo "1. scope decision (deps hooks full)"
expect "false false false" "push to main owes no heavy gate" push "" package.json
expect "true true true" "nightly owes all" schedule "" x
expect "true true true" "dispatch owes all" workflow_dispatch "" x
expect "true true true" "merge queue owes all" merge_group "" x
expect "true true true" "release PR owes all" pull_request release-please--branches--main CHANGELOG.md
expect "false false false" "a docs PR owes none" pull_request fix/docs README.md
expect "true false false" "a lockfile PR owes the audit" pull_request fix/dep docs/site/package-lock.json
expect "false true false" "a hooks PR owes coverage" pull_request fix/hook src/hooks/src/lib/a.ts
expect "true true true" "a ci.yml PR owes all" pull_request ci/x .github/workflows/ci.yml
expect "true true true" "a baseline PR owes all" pull_request fix/w tests/warnings-baselines.txt
expect "true true true" "an empty file list owes all" pull_request fix/e ""

echo "2. fails closed when the file list cannot be read"
rc=0
EVENT_NAME=pull_request HEAD_REF=fix/x HEAVY_SCOPE_FILES="$TMP/absent" bash "$SCOPE" > "$TMP/out" 2> "$TMP/err" || rc=$?
if [[ "$rc" -ne 0 && ! -s "$TMP/out" ]]; then ok "non-zero exit and no verdict"; else bad "rc=$rc"; fi

echo "3. ci.yml consumers run unless scope positively said false"
has "$CI" "!(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.deps == 'false')" "audit fails closed"
has "$CI" "!(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.hooks == 'false')" "coverage fails closed"
has "$CI" "if: steps.scope.outputs.full != 'false'" "ratchet fails closed"

echo "4. one fan-in: CI Summary needs every ci.yml job"
awk '/^jobs:/{on=1; next} on && /^  [A-Za-z0-9_-]+:$/ {sub(/:$/, ""); sub(/^  /, ""); print}' "$CI" > "$TMP/jobs"
awk '$0 == "  summary:" {on=1} on && /^    needs:/ {print; exit}' "$CI" \
  | sed 's/.*\[//; s/\].*//' | tr ',' '\n' | tr -d ' ' > "$TMP/needs"
missing=""
count=0
while IFS= read -r job; do
  [[ "$job" == summary ]] && continue
  count=$((count + 1))
  grep -qxF -- "$job" "$TMP/needs" || missing="$missing $job"
done < "$TMP/jobs"
if [[ "$count" -gt 10 && -z "$missing" ]]; then ok "all $count jobs aggregated"; else bad "not aggregated ($count jobs):$missing"; fi
for job in mods-validation playground-check; do
  has "$CI" "\"\${{ needs.${job}.result }}\" \\" "$job can turn the summary red"
done

echo "5. a push to main cannot cancel the nightly run"
has "$CI" 'group: ci-${{ github.event_name }}-${{ github.ref }}' "event is in the concurrency group"

echo "6. weekly release train"
has "$WEEKLY" "cron: '0 6 * * 0'" "Sunday 06:00 UTC"
has "$WEEKLY" 'hotfix_reason:' "hotfix dispatch"
has "$WEEKLY" 'gh workflow run release-please.yml' "dispatches the engine"
if grep -qE '^  workflow_call:|secrets\.' "$WEEKLY"; then bad "the train holds a stored secret"; else ok "the train holds no stored secret"; fi
has "$RP" 'skip-github-pull-request: ${{ steps.mode.outputs.skip_pr }}' "a push opens no new release PR"
if grep -qE 'gh pr merge|enable-pull-request-automerge' "$WEEKLY" "$RP"; then bad "a release workflow merges"; else ok "no release workflow merges"; fi
if grep -qE '^  schedule:' "$RP"; then bad "release-please.yml still has its own cron"; else ok "one cron owner"; fi

echo
echo "Results: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
