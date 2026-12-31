#!/usr/bin/env bash
# lean-ci wiring: the heavy-gate scope table, the behaviour checker on the
# real workflows, and mutation arms proving the checker goes red on each
# regression it exists for.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCOPE="$ROOT/scripts/ci/heavy-scope.sh"
CHECK="$ROOT/scripts/ci/check-lean-ci-wiring.py"
CI="$ROOT/.github/workflows/ci.yml"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-lean-ci.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }

# scope <event> <head ref> <file>  ->  "deps hooks"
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

echo "1. scope decision (deps hooks)"
expect "false false" "push to main owes no heavy gate" push "" package.json
expect "true true" "nightly owes all" schedule "" x
expect "true true" "dispatch owes all" workflow_dispatch "" x
expect "true true" "merge queue owes all" merge_group "" x
expect "true true" "release PR owes all" pull_request release-please--branches--main CHANGELOG.md
expect "false false" "a docs PR owes none" pull_request fix/docs README.md
expect "true false" "a lockfile PR owes the audit" pull_request fix/dep docs/site/package-lock.json
expect "false true" "a hooks PR owes coverage" pull_request fix/hook src/hooks/src/lib/a.ts
expect "true true" "a ci.yml PR owes all" pull_request ci/x .github/workflows/ci.yml
expect "true true" "a baseline PR owes all" pull_request fix/w tests/warnings-baselines.txt
expect "true true" "an empty file list owes all" pull_request fix/e ""
# The files endpoint truncates at 3000: a full page set cannot clear a gate.
big() { awk -v n="$1" 'BEGIN { for (i = 1; i <= n; i++) print "docs/f" i ".md" }'; }
expect "true true" "a 3000-file list owes all" pull_request fix/big "$(big 3000)"
expect "false false" "2999 docs files owe none (negative control)" pull_request fix/big "$(big 2999)"
rc=0
EVENT_NAME=pull_request HEAD_REF=fix/x HEAVY_SCOPE_FILES="$TMP/absent" bash "$SCOPE" > "$TMP/out" 2> "$TMP/err" || rc=$?
if [[ "$rc" -ne 0 && ! -s "$TMP/out" ]]; then ok "an unreadable file list gives no verdict"; else bad "unreadable list: rc=$rc"; fi

# A NUL-delimited list: a blank or whitespace-only name is not a real path, and
# a name with a newline stays one name.
scope_nul() {
  printf "$1" > "$TMP/nul"
  EVENT_NAME=pull_request HEAD_REF=fix/n HEAVY_SCOPE_FILES_NUL="$TMP/nul" bash "$SCOPE" 2> "$TMP/nul.err" \
    | sed 's/^[a-z]*=//' | tr '\n' ' ' | sed 's/ $//'
}
got="$(scope_nul ' \0')"
if [[ "$got" == "true true" ]]; then ok "a whitespace-only filename owes all"; else bad "whitespace-only filename: '$got'"; fi
got="$(scope_nul '\0\0')"
if [[ "$got" == "true true" ]]; then ok "empty records owe all"; else bad "empty records: '$got'"; fi
got="$(scope_nul 'docs/a.md\0 \0')"
if [[ "$got" == "true true" ]]; then ok "a real docs path next to a blank record owes all"; else bad "docs plus blank: '$got'"; fi
# Every NUL record counts once, so a bad record cannot lower the count under the cap.
nul_records() { awk -v n="$1" 'BEGIN { for (i = 1; i <= n; i++) printf "docs/f%d.md%c", i, 0 }'; }
run_nul_file() {
  EVENT_NAME=pull_request HEAD_REF=fix/n HEAVY_SCOPE_FILES_NUL="$1" bash "$SCOPE" 2> "$TMP/nul.err" \
    | sed 's/^[a-z]*=//' | tr '\n' ' ' | sed 's/ $//'
}
nul_records 2999 > "$TMP/nul2999"
got="$(run_nul_file "$TMP/nul2999")"
if [[ "$got" == "false false" ]]; then ok "2999 clean NUL records owe none (negative control)"; else bad "2999 NUL records: '$got'"; fi
{ nul_records 2999; printf ' \0'; } > "$TMP/nul3000"
got="$(run_nul_file "$TMP/nul3000")"
if [[ "$got" == "true true" ]]; then ok "a whitespace name among 3000 records owes all"; else bad "3000 with blank: '$got'"; fi
{ nul_records 2998; printf ' \0'; } > "$TMP/nul2999b"
got="$(run_nul_file "$TMP/nul2999b")"
if [[ "$got" == "true true" ]]; then ok "a whitespace name among 2999 records owes all"; else bad "2999 with blank: '$got'"; fi
got="$(scope_nul 'docs/a.md\0docs/b.md')"
if [[ "$got" == "true true" ]]; then ok "an unterminated final record owes all"; else bad "unterminated: '$got'"; fi
got="$(scope_nul 'docs/a.md')"
if [[ "$got" == "true true" ]]; then ok "a single unterminated record owes all"; else bad "single unterminated: '$got'"; fi
got="$(scope_nul 'docs/a\nsrc/hooks/x.ts.md\0')"
if [[ "$got" == "false false" ]]; then ok "a newline inside one name stays one docs path"; else bad "newline name: '$got'"; fi
got="$(scope_nul 'docs/a.md\0src/hooks/x.ts\0')"
if [[ "$got" == "false true" ]]; then ok "NUL list with a hooks path owes coverage"; else bad "NUL hooks: '$got'"; fi

# The real path: git, between the two commit ids the event names.
G=(git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null)
mkdir "$TMP/o" "$TMP/w"
"${G[@]}" -C "$TMP/o" init -q -b main
printf 'x' > "$TMP/o/f"
"${G[@]}" -C "$TMP/o" add -A
"${G[@]}" -C "$TMP/o" commit -qm base
BASE="$("${G[@]}" -C "$TMP/o" rev-parse HEAD)"
mkdir -p "$TMP/o/docs"
printf 'y' > "$TMP/o/docs/a.md"
"${G[@]}" -C "$TMP/o" add -A
"${G[@]}" -C "$TMP/o" commit -qm head
HEADSHA="$("${G[@]}" -C "$TMP/o" rev-parse HEAD)"
"${G[@]}" -C "$TMP/w" init -q -b main
"${G[@]}" -C "$TMP/w" remote add origin "$TMP/o"
gitscope() {
  (cd "$TMP/w" && EVENT_NAME=pull_request HEAD_REF=fix/g BASE_SHA="$1" HEAD_SHA="$2" bash "$SCOPE" 2> "$TMP/git.err" \
    | sed 's/^[a-z]*=//' | tr '\n' ' ' | sed 's/ $//')
}
got="$(gitscope "$BASE" "$HEADSHA")"
if [[ "$got" == "false false" ]]; then ok "git range: a docs change owes none"; else bad "git range: '$got'"; fi
got="$(gitscope "$BASE" "0000000000000000000000000000000000000001")"
if [[ "$got" == "true true" ]]; then ok "a head commit that cannot be resolved owes all"; else bad "moved head: '$got'"; fi
got="$(gitscope "" "")"
if [[ "$got" == "true true" ]]; then ok "no commit ids in the event owes all"; else bad "no ids: '$got'"; fi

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
if grep -qE 'gh pr merge|enable-pull-request-automerge' "$ROOT/.github/workflows/weekly-release.yml" "$ROOT/.github/workflows/release-please.yml"; then bad "a release workflow merges"; else ok "no release workflow merges"; fi
if grep -qE '^  schedule:' "$ROOT/.github/workflows/release-please.yml"; then bad "release-please.yml has its own cron"; else ok "one cron owner"; fi
if grep -qF "cron: '0 6 * * 0'" "$ROOT/.github/workflows/weekly-release.yml"; then ok "Sunday 06:00 UTC"; else bad "cron moved"; fi

echo "3. behaviour of the real workflows"
if python3 "$CHECK" "$ROOT" > "$TMP/real.log" 2>&1; then
  ok "checker green on this tree"
else
  bad "checker red on this tree"
fi
cat "$TMP/real.log"

# Each worker owns its workflow copy, checker scratch directory and log.
run_mutation() {
  local copy="$1" file="$2" expected="$5" want=1 rc=0
  if [[ "$expected" == PASS:* ]]; then want=0; fi
  mkdir -p "$copy/.github" "$copy/scripts"
  cp -R "$ROOT/.github/workflows" "$copy/.github/workflows"
  cp "$ROOT/.github/CODEOWNERS" "$ROOT/.github/zizmor.yml" "$copy/.github/"
  cp -R "$ROOT/scripts/ci" "$copy/scripts/ci"
  if ! python3 -c 'import sys,pathlib
p=pathlib.Path(sys.argv[1]); s=p.read_text(); old,new=sys.argv[2],sys.argv[3]
sys.exit(1) if old not in s else p.write_text(s.replace(old,new,1))' "$copy/$file" "$3" "$4"; then
    echo "mutation did not apply (anchor text gone)"
    return 1
  fi
  TMPDIR="$copy" python3 "$CHECK" "$copy" > "$copy/check.log" 2>&1 || rc=$?
  # A traceback after an earlier FAIL must never count as an expected rejection.
  if ! grep -Eq '^Results: [0-9]+ passed, [0-9]+ failed$' "$copy/check.log"; then
    tail -10 "$copy/check.log"
    return 1
  fi
  if [[ "$rc" -eq "$want" ]] && grep -qF "  $expected" "$copy/check.log"; then
    echo PASS > "$copy/result"
  else
    echo "expected $expected (rc=$rc)"
    grep -F 'FAIL:' "$copy/check.log" || true
    echo FAIL > "$copy/result"
  fi
}

# Wait in submission order, including the last partial batch. Only the
# parent updates the totals. A missing verdict is a failed case.
before_mutations=$((PASS + FAIL))
submitted=0
collected=0
reported=0
collect_batch() {
  local i copy
  while (( collected < submitted )); do
    i=$((collected + 1))
    copy="$TMP/mut-$i"
    if wait "${pids[$i]}" && [[ -s "$copy/result" ]]; then
      reported=$((reported + 1))
      if [[ "$(<"$copy/result")" == PASS ]]; then
        ok "${labels[$i]}"
      else
        bad "${labels[$i]}"
      fi
    else
      bad "${labels[$i]}: worker failed or gave no result"
    fi
    if [[ -s "$copy.log" ]]; then cat "$copy.log"; fi
    collected=$i
  done
}

# mutate <label> <file> <old> <new> [expected diagnostic]
mutate() {
  submitted=$((submitted + 1))
  local copy="$TMP/mut-$submitted"
  labels[$submitted]="$1"
  run_mutation "$copy" "$2" "$3" "$4" "${5:-FAIL:}" > "$copy.log" 2>&1 &
  pids[$submitted]=$!
  if (( submitted - collected == 4 )); then collect_batch; fi
}

echo "4. mutation arms"
RP=.github/workflows/release-please.yml
TRAIN=.github/workflows/weekly-release.yml
mutate "the engine may open a release PR" "$RP" 'skip-github-pull-request: true' 'skip-github-pull-request: false'
mutate "a blank hotfix reason is accepted" "$TRAIN" '-lt 10 ]' '-lt 0 ]'
mutate "a rejected trigger still opens" "$TRAIN" "    needs: validate
    if: github.ref == 'refs/heads/main'" '    needs: validate
    if: always()'
mutate "the engine runs on any ref" "$RP" "    if: github.ref == 'refs/heads/main'" "    if: github.ref != ''"
mutate "the train validate is skipped off main" "$TRAIN" '    name: Validate the trigger' "    name: Validate the trigger
    if: github.ref == 'refs/heads/main'"
mutate "the engine checks out the dispatch ref" "$RP" '          ref: refs/heads/main
' ''
mutate "the rebuild builds on the release branch" "$RP" 'git checkout --quiet --force --detach origin/main' 'git checkout --quiet --force --detach "origin/${BRANCH}"'
mutate "any bot's PR is rebuilt" "$RP" '"app/orchestkit-release-bot"|"orchestkit-release-bot[bot]"|"orchestkit-release-bot")
              ;;
            *)
              echo "::warning::Release PR #${NUM} on ${BRANCH} is authored by '\''${AUTHOR}'\'', not the release bot. Refusing to touch it."' '*)
              ;;
            nobody)
              echo "::warning::unused"'
mutate "an unreadable diff reads as allowed" "$RP" 'if ! CHANGED=$(git diff --name-only "origin/main...origin/${BRANCH}"); then' 'if ! CHANGED=$(git diff --name-only "origin/main...origin/${BRANCH}" || true); then'
CIY=.github/workflows/ci.yml
mutate "Private names renamed" .github/workflows/private-names.yml '    name: Private names' '    name: Renamed' "FAIL: every required check has a job that reports it (missing ['Private names']"
mutate "CodeQL loses the required language" .github/workflows/codeql.yml 'language: [javascript-typescript, python, actions]' 'language: [python, actions]' "FAIL: every required check has a job that reports it (missing ['CodeQL Analysis (javascript-typescript)']"
mutate "Private names behind paths" .github/workflows/private-names.yml '    branches: [main]' '    branches: [main]
    paths: [src/**]' "FAIL: no required check sits behind on.paths (found ['private-names.yml: Private names']"
mutate "CodeQL behind paths" .github/workflows/codeql.yml '  pull_request:
    branches: [main]' '  pull_request:
    branches: [main]
    paths: [src/**]' "FAIL: no required check sits behind on.paths (found ['codeql.yml: CodeQL Analysis (javascript-typescript)']"

# Use block scalars so the shell sees the comment and each added line.
mask_command() {
  local reason="FAIL: $3: run block must match exactly once"
  local label="$1" cmd="$2" block='run: |
          '
  mutate "$label or true" "$CIY" "run: $cmd" "$block$cmd || true" "$reason"
  mutate "$label then true" "$CIY" "run: $cmd" "$block$cmd; true" "$reason"
  mutate "$label pipes to cat" "$CIY" "run: $cmd" "$block$cmd | cat" "$reason"
  mutate "$label or echo" "$CIY" "run: $cmd" "$block$cmd || echo failed" "$reason"
  mutate "$label only echoed" "$CIY" "run: $cmd" "${block}echo $cmd" "$reason"
  mutate "$label exits zero" "$CIY" "run: $cmd" "$block$cmd
          exit 0" "$reason"
  mutate "$label disables errexit" "$CIY" "run: $cmd" "${block}set +e
          $cmd" "$reason"
  mutate "$label only in a comment" "$CIY" "run: $cmd" "$block# $cmd" "$reason"
}
mask_command "pinned gates" "node tests/ci/test-pinned-gates.mjs" "node tests/ci/test-pinned-gates.mjs"
mask_command "dependency audit" "bash .github/scripts/audit-gate.sh" security-audit

# The diagnostic is part of the contract. A crash or an unrelated failure
# cannot prove that a masked command or missing matrix leg was caught.
for suite in Skills Subagents; do
  case "$suite" in
    Skills) dir=skills ;;
    Subagents) dir=subagents ;;
  esac
  cmd="bash scripts/ci/ratchet-run.sh $suite bash scripts/ci/run-tests.sh tests/$dir --verbose"
  reason="FAIL: $suite: run block must match exactly once"
  mutate "$suite or true" "$CIY" "$cmd" "$cmd || true" "$reason"
  mutate "$suite exits zero" "$CIY" "$cmd" "$cmd
          exit 0" "$reason"
  mutate "$suite only in a comment" "$CIY" "$cmd" "# $cmd" "$reason"
done
mutate "Agents skipped with a decoy comment" "$CIY" '      - name: Run agent tests' '      - run: |
          # ratchet-run.sh Agents decoy
      - name: Run agent tests
        if: false' 'FAIL: Agents: the matched step must have no if'

masked_block() {
  mutate "$1 or true" "$CIY" "$2" "$2 || true" "FAIL: $3: run block must match exactly once"
}
masked_block Build 'tests/build --verbose' 'run-tests.sh tests/build'
masked_block Worktree 'tests/worktree --verbose' 'run-tests.sh tests/worktree'
masked_block External 'tests/external --verbose' 'run-tests.sh tests/external'
masked_block CI 'tests/ci --verbose --ci-shard "$SHARD" "$PINNED_GATES_OUTCOME"' 'run-tests.sh tests/ci'
masked_block Security 'tests/security --verbose' security-tests
masked_block Coverage 'npx vitest run --coverage' coverage-report
masked_block Agents 'tests/agents --verbose' Agents

QL=.github/workflows/codeql.yml
LANGS='language: [javascript-typescript, python, actions]'
mutate "explicit CodeQL language" "$QL" 'name: CodeQL Analysis' 'name: CodeQL Analysis (${{ matrix.language }})' 'PASS: every required check has a job'
# Replace the name and its axis together, leaving only a Python leg.
analysis="$(sed -n '/^    name: CodeQL Analysis$/,/^        language:/p' "$ROOT/$QL")"
python_only="$(printf '%s\n' "${analysis:?}" | sed '
  s/name: CodeQL Analysis$/name: CodeQL Analysis (${{ matrix.lang }})/
  s/language: .*/lang: [python]/
')"
mutate "wrong CodeQL axis cannot invent JavaScript" "$QL" "$analysis" "$python_only" "FAIL: every required check has a job that reports it (missing ['CodeQL Analysis (javascript-typescript)']"
mutate "null strategy" "$QL" "    strategy:
      fail-fast: false
      matrix:
        $LANGS" '    strategy: null' 'FAIL: CodeQL Analysis: strategy must be a mapping'
mutate "null matrix" "$QL" "matrix:
        $LANGS" 'matrix: null' 'FAIL: CodeQL Analysis: matrix must be a nonempty mapping'
mutate "matrix exclusion ignores case" "$QL" "$LANGS" "$LANGS
        exclude: [{language: JavaScript-TypeScript}]" "FAIL: every required check has a job that reports it (missing ['CodeQL Analysis (javascript-typescript)']"
mutate "null exclude" "$QL" "$LANGS" "$LANGS
        exclude: null" 'FAIL: CodeQL Analysis: matrix.exclude must be a list'
mutate "unrelated include does not affect required checks" .github/workflows/memory-sdk-compat.yml '        end: [floor, newest]' '        end: [floor, newest]
        include: [{end: preview}]' 'PASS: every required check has a job'
mutate "unsupported include" "$QL" "$LANGS" "$LANGS
        include: [{language: ruby}]" 'FAIL: CodeQL Analysis: matrix.include is unsupported'
mutate "numeric exclusion removes a text node version" "$CIY" "        node-version: ['22']" "        node-version: ['22']
        exclude: [{node-version: 22, shard: '4/4'}]" "FAIL: every required check has a job that reports it (missing ['TypeScript Tests (node 22, shard 4/4)']"
bracket="Unit Tests (node \${{ matrix['node-version'] }})"
mutate "bracket syntax gets a diagnostic" "$CIY" 'Unit Tests (node ${{ matrix.node-version }})' "$bracket" "FAIL: $bracket: matrix bracket syntax is unsupported"
mutate "TypeScript loses a shard" "$CIY" "shard: ['1/4', '2/4', '3/4', '4/4']" "shard: ['1/4', '2/4', '3/4']" "FAIL: every required check has a job that reports it (missing ['TypeScript Tests (node 22, shard 4/4)']"

mutate "Unit Tests lose node 22 on PRs" "$CIY" "fromJSON('[\"22\"]')" "fromJSON('[\"20\"]')" "FAIL: every required check has a job that reports it (missing ['Unit Tests (node 22)']"

mutate "first CI shard dropped" "$CIY" 'shard: [1, 2]' 'shard: [2]'
mutate "second CI shard dropped" "$CIY" 'shard: [1, 2]' 'shard: [1]'
mutate "both CI jobs run the entire directory" "$CIY" ' --ci-shard "$SHARD" "$PINNED_GATES_OUTCOME"' ''
mutate "CI step incorrectly scoped" "$CIY" '      - name: Run CI tests' '      - name: Run CI tests
        if: matrix.shard == 3'
mutate "build and worktree step on wrong shard" "$CIY" '      - name: Run build and worktree tests
        if: matrix.shard == 1' '      - name: Run build and worktree tests
        if: matrix.shard == 2'
mutate "external step on wrong shard" "$CIY" '      - name: Run external tests
        if: matrix.shard == 2' '      - name: Run external tests
        if: matrix.shard == 1'
mutate "pinned gates step on wrong shard" "$CIY" '      - id: pinned-gates
        if: matrix.shard == 1' '      - id: pinned-gates
        if: matrix.shard == 2'
mutate "Secret Scanning is disabled" "$CIY" '    name: Secret Scanning' '    name: Secret Scanning
    if: false'
mutate "Secret Scanning continues on error" "$CIY" '      - name: Run gitleaks' '      - name: Run gitleaks
        continue-on-error: true'
mutate "gitleaks is removed" "$CIY" 'uses: gitleaks/gitleaks-action@' 'uses: actions/cache@'
mutate "the summary forgets a skipped secret scan" "$CIY" 'if [[ "$SECRET_SCAN" != "success" ]]; then' 'if [[ "$SECRET_SCAN" == "never" ]]; then'
mutate "Dependency Audit is disabled" "$CIY" "!(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.deps == 'false') }}" 'false }}'
mutate "the dependency audit script is dropped" "$CIY" 'run: bash .github/scripts/audit-gate.sh' 'run: true'
mutate "Dependency Audit continues on error" "$CIY" '      - name: Audit the change (pull request)' '      - name: Audit the change (pull request)
        continue-on-error: true'
mutate "the summary forgets an owed audit" "$CIY" 'if [[ "$OWES_DEPS" == "true" && "$DEPENDENCY_AUDIT" != "success" ]]; then' 'if [[ "$OWES_DEPS" == "never" ]]; then'
mutate "Security Tests are disabled" "$CIY" '    name: Security Tests' '    name: Security Tests
    if: false'
mutate "Hook Coverage is disabled" "$CIY" "!(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.hooks == 'false') }}" 'false }}'
mutate "the summary forgets owed coverage" "$CIY" 'if [[ "$OWES_HOOKS" == "true" && "$COVERAGE" != "success" ]]; then' 'if [[ "$OWES_HOOKS" == "never" ]]; then'
mutate "the Agents ratchet wrapper is dropped" "$CIY" 'ratchet-run.sh Agents bash scripts/ci/run-tests.sh tests/agents' 'run-tests.sh tests/agents'
mutate "Agents & Skills is disabled" "$CIY" '    name: Agents & Skills' '    name: Agents & Skills
    if: false'
mutate "a job re-runs the full suite" "$CIY" 'ratchet-run.sh Subagents bash scripts/ci/run-tests.sh tests/subagents --verbose' 'ratchet-run.sh Subagents bash scripts/ci/run-tests.sh tests/subagents --verbose
          bash tests/run-all-tests.sh' 'FAIL: no job re-runs the full suite'
mutate "the summary expands an output into the script" "$CIY" 'if [[ "$RP_GATE" != "success" ]]; then' 'if [[ "${{ needs.rp-gate.result }}" != "success" ]]; then'
mutate "a push heals the release branch again" "$RP" "if: \${{ !cancelled() && github.event_name != 'push' }}" 'if: ${{ !cancelled() }}'
mutate "audit job gets a false conjunct" .github/workflows/ci.yml \
  "needs.heavy-scope.outputs.deps == 'false') }}" "needs.heavy-scope.outputs.deps == 'false') && false }}"
mutate "audit fails open, old text kept in a comment" .github/workflows/ci.yml \
  "!(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.deps == 'false') }}" \
  "needs.heavy-scope.outputs.deps == 'true' }} # !(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.deps == 'false')"
mutate "coverage exempted on the release PR again" .github/workflows/ci.yml \
  "needs.security-tests.result == 'success' && !(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.hooks == 'false')" \
  "needs.security-tests.result == 'success' && needs.rp-gate.outputs.skip != 'true' && !(needs.heavy-scope.result == 'success' && needs.heavy-scope.outputs.hooks == 'false')"
mutate "the validate job continues on error" "$TRAIN" '    name: Validate the trigger' '    name: Validate the trigger
    continue-on-error: true'
mutate "the validate step continues on error" "$TRAIN" '      - name: Only the cron or a reasoned hotfix from main' '      - name: Only the cron or a reasoned hotfix from main
        continue-on-error: true'
mutate "the train updates a person's branch" "$TRAIN" ' | select(.author.login | test("^(app/)?orchestkit-release-bot(\\[bot\\])?$"))' ''
mutate "an unreadable base falls back to the PR script" .github/workflows/ci.yml \
  'if [ -z "$BASE_SHA" ] || ! git fetch --no-tags --depth=1 origin "$BASE_SHA"; then' 'if false; then'
mutate "the missing-script decision reads the branch tip" .github/workflows/ci.yml \
  'if git cat-file -e "${BASE_SHA}:${script}"; then' \
  'if git fetch -q origin "$BASE_REF" && git cat-file -e "FETCH_HEAD:${script}"; then'
mutate "heavy-scope runs the PR head copy" .github/workflows/ci.yml \
  'script="${RUNNER_TEMP}/heavy-scope.sh"' 'script=scripts/ci/heavy-scope.sh'
mutate "a healing lookup trusts forks again" "$RP" ' | select(.isCrossRepository != true)' ''
mutate "the train updates a fork branch" "$TRAIN" 'select(.isCrossRepository != true) | ' ''
mutate "a lookup drops the 500 limit" "$RP" ' --limit 500' ''
mutate "the train gains a push trigger" "$TRAIN" '  schedule:' '  push:
  schedule:'
mutate "ci.yml puts required checks behind on.paths" .github/workflows/ci.yml '  pull_request:
    branches: [main]' '  pull_request:
    branches: [main]
    paths: [src/**]'
mutate "the version check goes behind on.paths" .github/workflows/version-check.yml '    branches: [main]' '    branches: [main]
    paths-ignore: [docs/**]'
mutate "a required check loses its job name" .github/workflows/ci.yml '    name: CI Summary' '    name: Summary'
mutate "the loop drops Secret Scanning" "$CIY" 'DEPENDENCY_AUDIT SECRET_SCAN UNIT' 'DEPENDENCY_AUDIT UNIT'
mutate "the loop drops Security Tests" "$CIY" 'HOOK_TS SECURITY_TESTS INTEGRATION' 'HOOK_TS INTEGRATION'
mutate "the summary ignores cancelled" "$CIY" '|| "$result" == "cancelled" ]]; then' ']]; then'
mutate "the summary runs only on success" "$CIY" '    timeout-minutes: 5
    if: always()' '    timeout-minutes: 5
    if: success()'
mutate "Secret Scanning skips pull requests" "$CIY" '    name: Secret Scanning' "    name: Secret Scanning
    if: github.event_name != 'pull_request'"
mutate "Security Tests skip pull requests" "$CIY" '    name: Security Tests' "    name: Security Tests
    if: github.event_name != 'pull_request'"
mutate "the security test step skips pull requests" "$CIY" '      - name: Run security tests' "      - name: Run security tests
        if: github.event_name != 'pull_request'"
mutate "a gate script loses its owner" .github/CODEOWNERS '/scripts/ci/heavy-scope.sh @yonatangross' ''
mutate "the 3000-file guard is dropped" scripts/ci/heavy-scope.sh 'if [[ "$count" -ge 3000 ]]; then' 'if false; then'
mutate "a catch-all owner returns" .github/CODEOWNERS '/.github/ @yonatangross' '* @yonatangross
/.github/ @yonatangross'
mutate "the unexpected-skip check is dropped" "$CIY" 'if [[ "$RP_SKIPPED" != "true" ]]; then' 'if [[ "$RP_SKIPPED" == "never" ]]; then'

collect_batch
echo "Mutation results: $reported of $submitted reported"
if (( PASS + FAIL - before_mutations != submitted || submitted == 0 )); then
  bad "incomplete mutation accounting"
fi

# The scope prints exactly two lines: the unused full= output is gone.
printf '%s\n' "README.md" > "$TMP/files"
lines="$(EVENT_NAME=pull_request HEAD_REF=fix/x HEAVY_SCOPE_FILES="$TMP/files" bash "$SCOPE" | wc -l | tr -d ' ')"
if [[ "$lines" == "2" ]]; then ok "heavy-scope prints two lines, no full= output"; else bad "heavy-scope prints $lines lines"; fi
if grep -q 'full=' "$SCOPE" "$CI"; then bad "a full= output is still named"; else ok "no full= output is named in the scope script or ci.yml"; fi

echo
echo "Results: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
