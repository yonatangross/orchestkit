#!/usr/bin/env bash
# GICU-lite wiring: the heavy-gate scope table, the behaviour checker on the
# real workflows, and mutation arms proving the checker goes red on each
# regression it exists for.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCOPE="$ROOT/scripts/ci/heavy-scope.sh"
CHECK="$ROOT/scripts/ci/check-gicu-wiring.py"
CI="$ROOT/.github/workflows/ci.yml"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-gicu.XXXXXX")"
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
rc=0
EVENT_NAME=pull_request HEAD_REF=fix/x HEAVY_SCOPE_FILES="$TMP/absent" bash "$SCOPE" > "$TMP/out" 2> "$TMP/err" || rc=$?
if [[ "$rc" -ne 0 && ! -s "$TMP/out" ]]; then ok "an unreadable file list gives no verdict"; else bad "unreadable list: rc=$rc"; fi

echo "2. one fan-in: CI Summary needs every ci.yml job"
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
if grep -qF 'group: ci-${{ github.event_name }}-${{ github.ref }}' "$CI"; then ok "a push cannot cancel the nightly"; else bad "event missing from the concurrency group"; fi
if grep -qE 'gh pr merge|enable-pull-request-automerge' "$ROOT/.github/workflows/weekly-release.yml" "$ROOT/.github/workflows/release-please.yml" "$ROOT/.github/workflows/release-approval.yml"; then bad "a release workflow merges"; else ok "no release workflow merges"; fi
if grep -qE '^  schedule:' "$ROOT/.github/workflows/release-please.yml"; then bad "release-please.yml has its own cron"; else ok "one cron owner"; fi
if grep -qF "cron: '0 6 * * 0'" "$ROOT/.github/workflows/weekly-release.yml"; then ok "Sunday 06:00 UTC"; else bad "cron moved"; fi

echo "3. behaviour of the real workflows"
if python3 "$CHECK" "$ROOT" > "$TMP/real.log" 2>&1; then
  ok "checker green on this tree"
else
  bad "checker red on this tree"
fi
cat "$TMP/real.log"

# mutate <label> <file> <old> <new>: the checker must go red on a broken copy.
mutate() {
  local label="$1" file="$2" copy="$TMP/mut" rc=0
  rm -rf "$copy"
  mkdir -p "$copy/.github" "$copy/scripts"
  cp -R "$ROOT/.github/workflows" "$copy/.github/workflows"
  cp "$ROOT/.github/CODEOWNERS" "$ROOT/.github/zizmor.yml" "$copy/.github/"
  cp -R "$ROOT/scripts/ci" "$copy/scripts/ci"
  if ! python3 -c 'import sys,pathlib
p=pathlib.Path(sys.argv[1]); s=p.read_text(); old,new=sys.argv[2],sys.argv[3]
sys.exit(1) if old not in s else p.write_text(s.replace(old,new,1))' "$copy/$file" "$3" "$4"; then
    bad "$label: mutation did not apply (anchor text gone)"
    return
  fi
  python3 "$CHECK" "$copy" > "$TMP/mut.log" 2>&1 || rc=$?
  if [[ "$rc" -eq 1 ]] && grep -q 'FAIL:' "$TMP/mut.log"; then
    ok "$label: checker went red"
  else
    bad "$label: survived (rc=$rc)"
  fi
}

echo "4. mutation arms"
RP=.github/workflows/release-please.yml
TRAIN=.github/workflows/weekly-release.yml
GATE=.github/workflows/release-approval.yml
SIGNAL=.github/workflows/release-approval-signal.yml
APPROVAL=scripts/ci/release-approval.sh
REFRESH=.github/workflows/release-approval-refresh.yml
REFRESHER=scripts/ci/release-approval-refresh.sh
mutate "the engine may open a release PR" "$RP" 'skip-github-pull-request: true' 'skip-github-pull-request: false'
mutate "a blank hotfix reason is accepted" "$TRAIN" '-lt 10 ]' '-lt 0 ]'
mutate "a rejected trigger still opens" "$TRAIN" '    needs: validate' '    needs: validate
    if: always()'
mutate "a push heals the release branch again" "$RP" "if: \${{ !cancelled() && github.event_name != 'push' }}" 'if: ${{ !cancelled() }}'
mutate "audit job gets a false conjunct" .github/workflows/ci.yml \
  "needs.heavy-scope.outputs.deps == 'false') }}" "needs.heavy-scope.outputs.deps == 'false') && false }}"
mutate "audit fails open, old text kept in a comment" .github/workflows/ci.yml \
  "!(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.deps == 'false') }}" \
  "needs.heavy-scope.outputs.deps == 'true' }} # !(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.deps == 'false')"
mutate "ratchet fails open, old text kept in a comment" .github/workflows/ci.yml \
  "if: steps.scope.outputs.full != 'false'" \
  "if: steps.scope.outputs.full == 'true' # if: steps.scope.outputs.full != 'false'"
mutate "coverage exempted on the release PR again" .github/workflows/ci.yml \
  "needs.security-tests.result == 'success' && !(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.hooks == 'false')" \
  "needs.security-tests.result == 'success' && needs.rp-gate.outputs.skip != 'true' && !(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.hooks == 'false')"
mutate "an old-sha approval releases" "$APPROVAL" '"APPROVED $HEAD_SHA" ]]' '"APPROVED $HEAD_SHA" || "$decision" == APPROVED* ]]'
mutate "a dismissal is ignored" "$APPROVAL" ' or .state == "DISMISSED"' ''
mutate "another account can approve" "$APPROVAL" 'select(.user.login == $who)' 'select(.user.login != "")'
mutate "armed auto-merge is let through" "$APPROVAL" '"$armed" == "no" ]]' '"$armed" != "never" ]]'
mutate "a shared sha is allowed" "$APPROVAL" '"$total" -eq 1 ]]' '"$total" -ge 1 ]]'
mutate "only the triggering PR is judged" "$APPROVAL" 'per_page=100" > "$tmp/prs.json"' 'per_page=100" > "$tmp/unused.json"'
mutate "PRs at any sha are mixed in" "$APPROVAL" ' and .head.sha == $sha' ''
mutate "one page of open PRs is read" "$APPROVAL" 'gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls?' 'gh api "repos/${GITHUB_REPOSITORY}/pulls?'
mutate "one page of reviews is read" "$APPROVAL" 'gh api --paginate "repos/${GITHUB_REPOSITORY}/pulls/' 'gh api "repos/${GITHUB_REPOSITORY}/pulls/'
mutate "the open list read is swallowed" "$APPROVAL" '> "$tmp/prs.json"
gh' '> "$tmp/prs.json" || true
gh'
mutate "the single PR read is swallowed" "$APPROVAL" '>> "$tmp/prs.json"' '>> "$tmp/prs.json" || true'
mutate "the reviews read is swallowed" "$APPROVAL" '> "$tmp/reviews.json"
#' '> "$tmp/reviews.json" || true
#'
mutate "the check writes a status instead" "$GATE" '      pull-requests: read' '      pull-requests: read
      statuses: write'
mutate "another job reports as release-approval" "$SIGNAL" '    name: Review changed' '    name: release-approval'
mutate "arming no longer runs the check" "$GATE" 'auto_merge_enabled, ' ''
mutate "the check takes the PR's own definition" "$GATE" '  pull_request_target:' '  pull_request:
  pull_request_target:'
mutate "the check checks out the PR head" "$GATE" \
  'ref: ${{ github.event.repository.default_branch }}' 'ref: ${{ github.event.pull_request.head.sha }}'
mutate "the check is skipped" "$GATE" '    name: release-approval' '    name: release-approval
    if: false'
mutate "the zizmor exception goes inline again" "$GATE" '  pull_request_target:' '  pull_request_target: # zizmor: ignore[dangerous-triggers]'
mutate "the check step continues on error" "$GATE" '      - name: Judge this head' '      - name: Judge this head
        continue-on-error: true'
mutate "the check job continues on error" "$GATE" '    name: release-approval' '    name: release-approval
    continue-on-error: true'
mutate "the check gains a secret" "$GATE" '          OPERATOR: yonatangross' '          OPERATOR: yonatangross
          EXTRA: ${{ secrets.RELEASE_BOT_PRIVATE_KEY }}'
mutate "the check watches another branch" "$GATE" 'branches: [main]' 'branches: [dev]'
mutate "another login is the approver" "$GATE" 'OPERATOR: yonatangross' 'OPERATOR: someone-else'
mutate "a look-alike login can approve" "$APPROVAL" 'select(.user.login == $who)' 'select(.user.login | test($who))'
mutate "workflow_run gains a branch filter" "$REFRESH" '    types: [completed]' '    types: [completed]
    branches: [main]'
mutate "a dismissal no longer signals" "$SIGNAL" 'types: [submitted, dismissed]' 'types: [submitted]'
mutate "the PR-controlled signal gains a write token" "$SIGNAL" 'permissions: {}' 'permissions:
  actions: write'
mutate "a review no longer refreshes release heads" "$REFRESH" "github.event_name == 'workflow_run' }}" "false }}"
mutate "a closed PR no longer refreshes" "$REFRESH" 'synchronize, closed]' 'synchronize]'
mutate "the re-run is not retried" "$REFRESHER" 'for _ in 1 2 3 4 5 6 7 8; do' 'for _ in 1; do'
mutate "a failed re-run is silent" "$REFRESHER" 'failed=1
    fi' 'failed=0
    fi'
mutate "the refresh continues on error" "$REFRESH" '    name: Re-run release-approval' '    name: Re-run release-approval
    continue-on-error: true'
mutate "the validate job continues on error" "$TRAIN" '    name: Validate the trigger' '    name: Validate the trigger
    continue-on-error: true'
mutate "the validate step continues on error" "$TRAIN" '      - name: Only the cron or a reasoned hotfix from main' '      - name: Only the cron or a reasoned hotfix from main
        continue-on-error: true'
mutate "the train updates a person's branch" "$TRAIN" ' | select(.author.login | test("orchestkit-release-bot"))' ''
mutate "an unreadable base falls back to the PR script" .github/workflows/ci.yml \
  'git rev-parse --verify --quiet "origin/${BASE_REF}^{commit}" > /dev/null || {' 'true || {'
mutate "heavy-scope runs the PR head copy" .github/workflows/ci.yml \
  'script="${RUNNER_TEMP}/heavy-scope.sh"' 'script=scripts/ci/heavy-scope.sh'
mutate "a healing lookup trusts forks again" "$RP" ' | select(.isCrossRepository != true)' ''
mutate "the train updates a fork branch" "$TRAIN" 'select(.isCrossRepository != true) | ' ''
mutate "a lookup drops the 500 limit" "$RP" ' --limit 500' ''
mutate "a catch-all owner returns" .github/CODEOWNERS '/.github/ @yonatangross' '* @yonatangross
/.github/ @yonatangross'

echo
echo "Results: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
