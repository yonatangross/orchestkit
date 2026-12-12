#!/usr/bin/env bash
# Test: the Release-Please File Guard lets a dependabot[bot] range bump in the
# whole-file governed pyproject.toml through, and nothing broader.
#
# The "Fail if PR touches governed files" and "Allow bot PRs and labeled
# overrides to proceed" step bodies are lifted LIVE from the workflow (same
# extract_step idea as test-workflow-step-fault-arms.sh) and run against real
# fixture git repos built from the repo's own pyproject.toml, with the real
# .github/scripts/dependabot-dependency-only.py committed on the fixture's base tip
# (the step reads the checker from the base tip, never from the PR head).
#
# Arms (P = passes the guard, F = fails it):
#   P1  dependabot[bot] PR, root pyproject range bumps only
#   F1  P1 plus a later HUMAN commit that edits the version line
#   F2  P1 plus a later commit editing the version line, commit list all bot
#       (the line rule alone must refuse it)
#   F3  P1 plus a later commit editing CLAUDE.md, commit list all bot
#   F4  P1 plus a later commit editing CHANGELOG.md, commit list all bot
#   F5  human PR making the same dependency edit, no label
#   P2  human PR with the same edit, release-please-override label (bot-check step)
#   F6  PR authored by a human whose commits claim to be dependabot
#   F7  PR authored by dependabot[bot] but one commit is human-committed
#   F8  dependabot[bot] PR from a fork
#   F9  dependabot[bot] PR, commit list unavailable (fetch failed)
#   F10 dependabot[bot] PR that adds a dependency
#   F11 dependabot[bot] PR that puts a spec-shaped line in a non-dependency array
#   F12 dependabot[bot] PR that edits requires-python
#   F13 dependabot[bot] PR whose head ref is not dependabot/*
#   S1  bot-check step: no label, dependabot author -> guard NOT skipped
#   S2  bot-check step: human with the label -> skipped (existing behaviour)
#
# Synthetic merge checkout (on pull_request, HEAD is refs/pull/N/merge, not a
# PR commit; the step must evaluate HEAD_SHA from the event payload). The API
# commit list in these rows is written from shas recorded while the fixture
# was built, never from the checker's own rev-list:
#   M1  P  HEAD = merge of the PR tip into a moved main, API list = PR commits
#   M2  F  same, plus a human commit on the PR branch
#   M3  F  same, plus a merge commit pushed by a human onto the PR branch
#   M4  F  M3 with an API list that omits the human merge (last sha != head)
#   M5  F  M1 with no HEAD_SHA in the environment
#
# Branch-name skip (bot-check step): a name grants nothing without provenance:
#   B1  F  human PR on a release-please--* branch is NOT skipped
#   B2  F  release bot author but head repo is a fork: NOT skipped
#   B3  F  human PR on a chore/cc-snapshot-* branch is NOT skipped
#   B4  F  release bot author with no head repo in the payload: NOT skipped
#   B5  P  release bot PR from this repo on a release-please branch: skipped
#   B6  P  github-actions[bot] PR from this repo: skipped
#
# Requirement parsing (every requirement parsed whole on both sides):
#   R1  F  junk after the operator
#   R2  F  URL / direct reference
#   R3  F  invalid version after a valid operator
#   R4  F  changed environment marker
#   R5  F  changed extra
#   R6  F  removed requirement (F10 covers an added one)
#   R7  P  wildcard bump ruff>=0.8.0 -> ruff==0.15.*
#
# RPG_WF / RPG_CHECKER point the test at another workflow / checker (used to
# show a row failing on an older revision); unset, the repo's own files run.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
WF="${RPG_WF:-$REPO_ROOT/.github/workflows/release-please-guard.yml}"
GATE_SRC="${RPG_CHECKER:-$REPO_ROOT/.github/scripts/dependabot-dependency-only.py}"

echo "=== release-please guard: dependabot dependency-only exception ==="
echo ""

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-rpg-dep.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

extract_step() {
    awk -v want="$2" '
        function indent(s,  m) { match(s, /^ */); return RLENGTH }
        BEGIN { state = 0 }
        state == 0 && $0 ~ "^ *- name: " {
            name = $0; sub(/^ *- name: /, "", name); sub(/ *$/, "", name)
            if (name == want) state = 1
            next
        }
        state == 1 && $0 ~ /^ *run: \|/ { runind = indent($0); state = 2; next }
        state == 1 && $0 ~ "^ *- name: " { exit }
        state == 2 {
            if ($0 ~ /^ *$/) { print ""; next }
            if (indent($0) <= runind) exit
            print substr($0, runind + 3)
        }
    ' "$1"
}

GUARD="$WORK/guard.sh"; extract_step "$WF" "Fail if PR touches governed files" > "$GUARD"
BOTCHK="$WORK/botcheck.sh"; extract_step "$WF" "Allow bot PRs and labeled overrides to proceed" > "$BOTCHK"
for f in "$GUARD" "$BOTCHK"; do
    [[ -s "$f" ]] || { echo "  FAIL: could not lift a step body from $WF (renamed?)"; exit 1; }
done
ok "lifted both step bodies"
[[ -s "$GATE_SRC" ]] || { echo "  FAIL: missing $GATE_SRC"; exit 1; }

# ------------------------------------------------------------------ fixtures
LAST_OUT="$WORK/last-guard.out"
new_repo() { # <name> -> prints dir; base = real pyproject + governed files, checker committed
    local d="$WORK/$1"; mkdir -p "$d/.github/scripts"
    git -C "$d" init -q -b main
    git -C "$d" config user.email t@t; git -C "$d" config user.name t; git -C "$d" config commit.gpgsign false
    git -C "$REPO_ROOT" show HEAD:pyproject.toml > "$d/pyproject.toml"
    printf '# CLAUDE.md\nVersion 10.22.2\n' > "$d/CLAUDE.md"
    printf '# Changelog\n' > "$d/CHANGELOG.md"
    echo r > "$d/README.md"
    cp "$GATE_SRC" "$d/.github/scripts/dependabot-dependency-only.py"
    git -C "$d" add -A; git -C "$d" commit -qm base
    git -C "$d" update-ref refs/remotes/origin/main HEAD
    echo "$d"
}
sedi() { sed -i.bak "$1" "$2"; rm -f "$2.bak"; }
# insert_after <file> <exact line> <new line>: portable (BSD sed has no \n in a replacement)
insert_after() { awk -v a="$2" -v b="$3" '{ print } $0 == a { print b }' "$1" > "$1.new" && mv "$1.new" "$1"; }
commit_all() { git -C "$1" add -A; git -C "$1" commit -qm "$2"; }
bump_deps() { # the shape Dependabot writes: ranges move, names and structure stay
    sedi 's/"anthropic>=0.40.0,<2"/"anthropic>=0.40.0,<3"/' "$1/pyproject.toml"
    sedi 's/"ruff>=0.8.0"/"ruff>=0.15.0"/' "$1/pyproject.toml"
    sedi 's/"pytest>=8.0.0"/"pytest>=9.0.0"/' "$1/pyproject.toml"
}
# commits_json <dir> <out> [human]: all commits dependabot[bot]/web-flow/verified;
# with "human" the newest commit is authored and committed by a person.
# Oldest first, the order the pulls/N/commits API returns.
commits_json() {
    local d="$1" out="$2" human="${3:-}" head
    head="$(git -C "$d" rev-parse HEAD)"
    git -C "$d" rev-list --reverse origin/main..HEAD | jq -R --arg head "$head" --arg human "$human" '
        {sha: ., author: {login: "dependabot[bot]"}, committer: {login: "web-flow"},
         commit: {verification: {verified: true}}}
        | if ($human == "human" and .sha == $head)
          then .author.login = "octocat" | .committer.login = "octocat" | .commit.verification.verified = false
          else . end' | jq -s . > "$out"
}

# run_guard <dir> <out-var> <env...>: lift-and-run the Fail step in <dir>.
# /tmp/ in the body is rewritten to a per-case scratch dir; governed lists and
# the changed-file list are produced the way the workflow's earlier steps do.
run_guard() {
    local d="$1"; shift
    local t
    t="$(mktemp -d "$WORK/guard.XXXXXX")"
    sed "s#/tmp/#$t/#g" "$GUARD" > "$t/body.sh"
    jq -r '(.packages[]["extra-files"] // []) | .[] | select(.type != "json" or (.jsonpath // "") == "") | .path' \
        "$REPO_ROOT/.release-please-config.json" > "$t/governed.txt"
    printf '.release-please-manifest.json\nCHANGELOG.md\nversion.txt\n' >> "$t/governed.txt"
    jq -r '(.packages[]["extra-files"] // []) | .[] | select(.type == "json" and (.jsonpath // "") != "") | "\(.path)\t\(.jsonpath)"' \
        "$REPO_ROOT/.release-please-config.json" | sort -u > "$t/governed-fields.txt"
    git -C "$d" diff --name-only origin/main...HEAD > "$t/changed.txt"
    [[ -n "${COMMITS_FILE:-}" && -f "${COMMITS_FILE:-}" ]] && cp "$COMMITS_FILE" "$t/pr-commits.json"
    # HEAD_SHA defaults to the checkout's HEAD (a linear PR branch, where
    # HEAD is the PR head); merge-checkout rows pass the PR tip explicitly,
    # and a later HEAD_SHA= argument overrides this default.
    local rc=0 hs
    hs="$(git -C "$d" rev-parse HEAD)"
    ( cd "$d" && env BASE_REF=main HEAD_SHA="$hs" "$@" bash -e "$t/body.sh" > "$t/out" 2>&1 ) || rc=$?
    cp "$t/out" "$LAST_OUT"; echo "$rc"
}

expect() { # <label> <P|F> <rc>
    if [[ "$2" == P && "$3" == 0 ]]; then ok "$1"
    elif [[ "$2" == F && "$3" != 0 ]]; then ok "$1"
    else bad "$1 (rc=$3, wanted $2): $(grep -E 'notice|error' "$LAST_OUT" | head -4 | tr '\n' '|')"; fi
}

BOT=(PR_AUTHOR='dependabot[bot]' HEAD_REF=dependabot/pip/pip-minor-patch-abc123 HEAD_REPO=o/r BASE_REPO=o/r)

# ----------------------------------------------------------------------- P1
d="$(new_repo p1)"; bump_deps "$d"; commit_all "$d" "chore(deps): bump the pip-minor-patch group"
COMMITS_FILE="$WORK/p1.json"; commits_json "$d" "$COMMITS_FILE"
expect "P1 dependabot range bumps only passes" P "$(run_guard "$d" "${BOT[@]}")"

# ----------------------------------------------------------------------- F1
# Any current version: a pinned "10.22.2" went stale when main released 10.22.3
# and made this sed a no-op (then the commit below had nothing to commit).
sedi 's/^version = "[^"]*"/version = "99.0.0"/' "$d/pyproject.toml"; commit_all "$d" "human edits version"
COMMITS_FILE="$WORK/f1.json"; commits_json "$d" "$COMMITS_FILE" human
expect "F1 later human commit editing the version line fails" F "$(run_guard "$d" "${BOT[@]}")"
# ----------------------------------------------------------------------- F2
COMMITS_FILE="$WORK/f2.json"; commits_json "$d" "$COMMITS_FILE"
expect "F2 version line edit fails even with an all-bot commit list" F "$(run_guard "$d" "${BOT[@]}")"

# ----------------------------------------------------------------------- F3
d="$(new_repo f3)"; bump_deps "$d"; commit_all "$d" "bump"; echo "edit" >> "$d/CLAUDE.md"; commit_all "$d" "edit CLAUDE.md"
COMMITS_FILE="$WORK/f3.json"; commits_json "$d" "$COMMITS_FILE"
expect "F3 added CLAUDE.md edit fails" F "$(run_guard "$d" "${BOT[@]}")"
# ----------------------------------------------------------------------- F4
d="$(new_repo f4)"; bump_deps "$d"; commit_all "$d" "bump"; echo "- entry" >> "$d/CHANGELOG.md"; commit_all "$d" "edit CHANGELOG.md"
COMMITS_FILE="$WORK/f4.json"; commits_json "$d" "$COMMITS_FILE"
expect "F4 added CHANGELOG.md edit fails" F "$(run_guard "$d" "${BOT[@]}")"

# ----------------------------------------------------------------------- F5, P2
d="$(new_repo f5)"; bump_deps "$d"; commit_all "$d" "chore(deps): bump"
COMMITS_FILE=""; expect "F5 human PR with the same dependency edit, no label, fails" F \
    "$(run_guard "$d" PR_AUTHOR=octocat HEAD_REF=feat/deps HEAD_REPO=o/r BASE_REPO=o/r)"
b="$WORK/p2.out"
rc=0; ( env PR_AUTHOR=octocat HEAD_REF=feat/deps BASE_REF=main 'PR_LABELS=["dependencies","release-please-override"]' \
    GITHUB_OUTPUT="$b" bash -e "$BOTCHK" > "$WORK/p2.log" 2>&1 ) || rc=$?
if [[ "$rc" == 0 ]] && grep -q 'skip=true' "$b"; then ok "P2 human PR with the override label still skips the guard (existing behaviour)"; else bad "P2 rc=$rc $(cat "$b" 2>/dev/null)"; fi

# ----------------------------------------------------------------------- S1, S2
b="$WORK/s1.out"; : > "$b"; rc=0
( env PR_AUTHOR='dependabot[bot]' HEAD_REF=dependabot/pip/x BASE_REF=main 'PR_LABELS=["dependencies"]' \
    GITHUB_OUTPUT="$b" bash -e "$BOTCHK" > "$WORK/s1.log" 2>&1 ) || rc=$?
if [[ "$rc" == 0 ]] && grep -q 'skip=false' "$b"; then ok "S1 dependabot PR without the label is NOT skipped by the bot-check step"; else bad "S1 rc=$rc $(cat "$b")"; fi
b="$WORK/s2.out"; : > "$b"; rc=0
( env PR_AUTHOR=octocat HEAD_REF=feat/x BASE_REF=main 'PR_LABELS=["dependencies"]' GITHUB_OUTPUT="$b" bash -e "$BOTCHK" > "$WORK/s2.log" 2>&1 ) || rc=$?
if [[ "$rc" == 0 ]] && grep -q 'skip=false' "$b"; then ok "S2 human PR without the label is not skipped"; else bad "S2 rc=$rc $(cat "$b")"; fi

# ----------------------------------------------------------------------- F6
d="$(new_repo f6)"; bump_deps "$d"; commit_all "$d" "chore(deps): bump"
COMMITS_FILE="$WORK/f6.json"; commits_json "$d" "$COMMITS_FILE"
expect "F6 human-authored PR whose commits claim to be dependabot fails" F \
    "$(run_guard "$d" PR_AUTHOR=octocat HEAD_REF=dependabot/pip/pip-minor-patch-abc123 HEAD_REPO=o/r BASE_REPO=o/r)"
# ----------------------------------------------------------------------- F7
COMMITS_FILE="$WORK/f7.json"; commits_json "$d" "$COMMITS_FILE" human
expect "F7 dependabot PR with a human-committed commit fails" F "$(run_guard "$d" "${BOT[@]}")"
# ----------------------------------------------------------------------- F8
COMMITS_FILE="$WORK/f6.json"
expect "F8 dependabot PR from a fork fails" F \
    "$(run_guard "$d" PR_AUTHOR='dependabot[bot]' HEAD_REF=dependabot/pip/x HEAD_REPO=fork/r BASE_REPO=o/r)"
# ----------------------------------------------------------------------- F9
COMMITS_FILE=""
expect "F9 dependabot PR with no commit list fails closed" F "$(run_guard "$d" "${BOT[@]}")"
if grep -Fq "::error::PR modifies files governed by release-please." "$LAST_OUT"; then
    ok "F9 reports the governed file violation"
else
    bad "F9 did not reach the governed file check"
fi
# ----------------------------------------------------------------------- F13
COMMITS_FILE="$WORK/f6.json"
expect "F13 dependabot author on a non-dependabot/ head ref fails" F \
    "$(run_guard "$d" PR_AUTHOR='dependabot[bot]' HEAD_REF=feat/x HEAD_REPO=o/r BASE_REPO=o/r)"

# ----------------------------------------------------------------------- F10
d="$(new_repo f10)"; insert_after "$d/pyproject.toml" '    "pytest-cov>=6.0.0",' '    "evilpkg>=1.0",'; commit_all "$d" "adds a dependency"
COMMITS_FILE="$WORK/f10.json"; commits_json "$d" "$COMMITS_FILE"
expect "F10 an added dependency fails" F "$(run_guard "$d" "${BOT[@]}")"
# ----------------------------------------------------------------------- F11
# The only changed line is spec-shaped, so the line rule passes it; the TOML
# comparison must catch that it sits in [tool.ruff] exclude, not a dependency array.
d="$(new_repo f11)"; insert_after "$d/pyproject.toml" '    ".git",' '    "sneaky>=1.0",'; commit_all "$d" "spec-shaped line in ruff exclude"
COMMITS_FILE="$WORK/f11.json"; commits_json "$d" "$COMMITS_FILE"
expect "F11 a spec-shaped line outside the dependency arrays fails" F "$(run_guard "$d" "${BOT[@]}")"
# ----------------------------------------------------------------------- F12
d="$(new_repo f12)"; sedi 's/^requires-python = ">=3.11"/requires-python = ">=3.12"/' "$d/pyproject.toml"; commit_all "$d" "raise python floor"
COMMITS_FILE="$WORK/f12.json"; commits_json "$d" "$COMMITS_FILE"
expect "F12 a requires-python edit fails" F "$(run_guard "$d" "${BOT[@]}")"

# ------------------------------------------------------ M1..M5 merge checkout
# api_list <out> <sha:who>...: the API commit list, oldest first, written from
# shas recorded while building the fixture (who = bot or human).
api_list() {
    local out="$1"; shift
    printf '%s\n' "$@" | jq -R 'split(":") as [$sha, $who]
        | if $who == "bot"
          then {sha: $sha, author: {login: "dependabot[bot]"}, committer: {login: "web-flow"}, commit: {verification: {verified: true}}}
          else {sha: $sha, author: {login: "octocat"}, committer: {login: "octocat"}, commit: {verification: {verified: false}}} end' \
        | jq -s . > "$out"
}
# merge_fixture <name>: PR branch with one Dependabot range bump, main moved on
# afterwards, HEAD detached at the merge of the PR tip into the moved main (the
# shape of refs/pull/N/merge). Sets MF_DIR and MF_BOT (the bot commit sha).
merge_fixture() {
    local d; d="$(new_repo "$1")"
    git -C "$d" checkout -q -b pr
    bump_deps "$d"; commit_all "$d" "chore(deps): bump the pip-minor-patch group"
    MF_BOT="$(git -C "$d" rev-parse HEAD)"
    git -C "$d" checkout -q main
    echo "main moved" >> "$d/README.md"; commit_all "$d" "main moves on"
    git -C "$d" update-ref refs/remotes/origin/main main
    MF_DIR="$d"
}
merge_into_head() { # <dir>: detach at the moved main and merge pr into it
    git -C "$1" checkout -q --detach main
    git -C "$1" merge -q --no-ff --no-edit pr
}

merge_fixture m1; d="$MF_DIR"; merge_into_head "$d"
COMMITS_FILE="$WORK/m1.json"; api_list "$COMMITS_FILE" "$MF_BOT:bot"
expect "M1 merge checkout, PR head passed as HEAD_SHA, range bumps pass" P \
    "$(run_guard "$d" "${BOT[@]}" HEAD_SHA="$MF_BOT")"
COMMITS_FILE="$WORK/m1.json"
expect "M5 merge checkout with no HEAD_SHA fails closed" F "$(run_guard "$d" "${BOT[@]}" HEAD_SHA=)"

merge_fixture m2; d="$MF_DIR"
git -C "$d" checkout -q pr; echo "# human" >> "$d/pyproject.toml"; commit_all "$d" "human touch"
m2_human="$(git -C "$d" rev-parse HEAD)"; merge_into_head "$d"
COMMITS_FILE="$WORK/m2.json"; api_list "$COMMITS_FILE" "$MF_BOT:bot" "$m2_human:human"
expect "M2 merge checkout, human commit on the PR branch fails" F \
    "$(run_guard "$d" "${BOT[@]}" HEAD_SHA="$m2_human")"

merge_fixture m3; d="$MF_DIR"
git -C "$d" checkout -q pr; git -C "$d" merge -q --no-ff --no-edit main
m3_merge="$(git -C "$d" rev-parse HEAD)"; merge_into_head "$d"
COMMITS_FILE="$WORK/m3.json"; api_list "$COMMITS_FILE" "$MF_BOT:bot" "$m3_merge:human"
expect "M3 merge checkout, human-pushed merge commit on the PR branch fails" F \
    "$(run_guard "$d" "${BOT[@]}" HEAD_SHA="$m3_merge")"
COMMITS_FILE="$WORK/m4.json"; api_list "$COMMITS_FILE" "$MF_BOT:bot"
expect "M4 API list without the human merge (last sha is not the head) fails" F \
    "$(run_guard "$d" "${BOT[@]}" HEAD_SHA="$m3_merge")"

# ------------------------------------------------------ B1..B6 bot-check step
botcheck() { # <label> <want skip value> <env...>
    local label="$1" want="$2"; shift 2
    local b="$WORK/bc.$RANDOM.out" rc=0; : > "$b"
    ( env BASE_REF=main 'PR_LABELS=["dependencies"]' GITHUB_OUTPUT="$b" "$@" bash -e "$BOTCHK" > "$b.log" 2>&1 ) || rc=$?
    if [[ "$rc" == 0 ]] && grep -qx "skip=$want" "$b"; then ok "$label"; else bad "$label (rc=$rc, got $(tr '\n' ' ' < "$b"), wanted skip=$want)"; fi
}
botcheck "B1 human PR on a release-please--* branch is not skipped" false \
    PR_AUTHOR=octocat HEAD_REF=release-please--branches--main--components--ork HEAD_REPO=o/r BASE_REPO=o/r
botcheck "B2 release bot author from a fork is not skipped" false \
    PR_AUTHOR='orchestkit-release-bot[bot]' HEAD_REF=release-please--branches--main HEAD_REPO=fork/r BASE_REPO=o/r
botcheck "B3 human PR on a chore/cc-snapshot-* branch is not skipped" false \
    PR_AUTHOR=octocat HEAD_REF=chore/cc-snapshot-123 HEAD_REPO=o/r BASE_REPO=o/r
botcheck "B4 release bot author with no head repo in the payload is not skipped" false \
    PR_AUTHOR='orchestkit-release-bot[bot]' HEAD_REF=release-please--branches--main HEAD_REPO= BASE_REPO=o/r
botcheck "B5 release bot PR from this repo is skipped" true \
    PR_AUTHOR='orchestkit-release-bot[bot]' HEAD_REF=release-please--branches--main HEAD_REPO=o/r BASE_REPO=o/r
botcheck "B6 github-actions[bot] PR from this repo is skipped" true \
    PR_AUTHOR='github-actions[bot]' HEAD_REF=chore/cc-floor-bump HEAD_REPO=o/r BASE_REPO=o/r

# ------------------------------------------------------ R1..R7 requirement parsing
# req_row <name> <sed expression>: one Dependabot-attributed commit applying the
# edit; prints the guard rc.
req_row() {
    local d; d="$(new_repo "$1")"; sedi "$2" "$d/pyproject.toml"
    git -C "$d" diff --quiet && { echo "fixture edit $2 changed nothing" >&2; echo 99; return; }
    commit_all "$d" "chore(deps): $1"
    COMMITS_FILE="$WORK/$1.json"; commits_json "$d" "$COMMITS_FILE"
    run_guard "$d" "${BOT[@]}"
}
expect "R1 junk after the operator fails" F \
    "$(req_row r1 's/"anthropic>=0.40.0,<2"/"anthropic>=0.40.0,<3 junk"/')"
expect "R2 URL requirement fails" F \
    "$(req_row r2 's#"anthropic>=0.40.0,<2"#"anthropic>=0.40.0,<3 @ https://evil.example/a.whl"#')"
expect "R3 invalid version after a valid operator fails" F \
    "$(req_row r3 's/"ruff>=0.8.0"/"ruff>=latest"/')"
expect "R4 changed environment marker fails" F \
    "$(req_row r4 "s/\"anthropic>=0.40.0,<2\"/\"anthropic>=0.40.0,<3; python_version < '3.13'\"/")"
expect "R5 changed extra fails" F \
    "$(req_row r5 's/"anthropic>=0.40.0,<2"/"anthropic[vertex]>=0.40.0,<3"/')"
expect "R6 removed requirement fails" F \
    "$(req_row r6 '/^    "ruff>=0.8.0",$/d')"
expect "R7 wildcard bump passes" P \
    "$(req_row r7 's/"ruff>=0.8.0"/"ruff==0.15.*"/')"

# Control for the fixture itself: the unchanged real checker accepts what P1 builds
d="$(new_repo c1)"; bump_deps "$d"; commit_all "$d" "bump"
base="$(git -C "$d" rev-parse origin/main)"; tip="$(git -C "$d" rev-parse HEAD)"
if (cd "$d" && python3 -I .github/scripts/dependabot-dependency-only.py dependency-only "$base" "$tip" pyproject.toml >/dev/null); then ok "checker control: range bumps accepted"; else bad "checker control rejected a range bump"; fi

# ------------------------------------------------------ N1..N7 field-level files
HUMAN=(PR_AUTHOR=octocat HEAD_REF=feat/x HEAD_REPO=o/r BASE_REPO=o/r)
COMMITS_FILE=""
# field_repo <name> <path> <content>: <path> already exists on the base tip
field_repo() {
    local d; d="$(new_repo "$1")"; mkdir -p "$(dirname "$d/$2")"; printf '%s\n' "$3" > "$d/$2"
    commit_all "$d" "base has $2"; git -C "$d" update-ref refs/remotes/origin/main HEAD
    echo "$d"
}
d="$(new_repo n1)"; mkdir -p "$d/plugins/ork-agy"
echo '{"name":"ork","version":"1.0.0"}' > "$d/plugins/ork-agy/plugin.json"; commit_all "$d" "add a governed file"
expect "N1 a new field-level governed file passes (#5633)" P "$(run_guard "$d" "${HUMAN[@]}")"

d="$(field_repo n2 manifests/ork.json '{"version":"1.0.0","description":"a"}')"
echo '{"version":"1.0.1","description":"a"}' > "$d/manifests/ork.json"; commit_all "$d" "bump"
expect "N2 an edited version field fails" F "$(run_guard "$d" "${HUMAN[@]}")"

d="$(field_repo n3 manifests/ork.json '{"version":"1.0.0","description":"a"}')"
echo '{"version":"1.0.0","description":"b"}' > "$d/manifests/ork.json"; commit_all "$d" "describe"
expect "N3 an edit that leaves the version alone passes" P "$(run_guard "$d" "${HUMAN[@]}")"

d="$(field_repo n4 manifests/ork.json 'not json')"
echo '{"version":"1.0.0"}' > "$d/manifests/ork.json"; commit_all "$d" "repair"
expect "N4 an unreadable base file fails closed" F "$(run_guard "$d" "${HUMAN[@]}")"

d="$(field_repo n5 manifests/ork.json '{"version":"1.0.0"}')"
git -C "$d" rm -q manifests/ork.json; git -C "$d" commit -qm delete
expect "N5 deleting a governed file fails" F "$(run_guard "$d" "${HUMAN[@]}")"

mkt='{"version":"1.0.0","plugins":[{"version":"0.9.0"},{"version":"1.0.0"}]}'
d="$(field_repo n6 .claude-plugin/marketplace.json "$mkt")"
echo '{"version":"1.0.0","plugins":[{"version":"0.9.0"},{"version":"9.9.9"}]}' > "$d/.claude-plugin/marketplace.json"; commit_all "$d" "bump nested"
expect "N6 an edited plugins[1].version fails" F "$(run_guard "$d" "${HUMAN[@]}")"

d="$(field_repo n7 .claude-plugin/marketplace.json "$mkt")"
echo '{"version":"1.0.0","plugins":[{"version":"1.0.0"},{"version":"1.0.0"}],"x":1}' > "$d/.claude-plugin/marketplace.json"; commit_all "$d" "other fields"
expect "N7 an edit that leaves both governed versions alone passes" P "$(run_guard "$d" "${HUMAN[@]}")"

# N8: `git show` writes the whole base file, then fails. A PATH shim does it.
mkdir -p "$WORK/shim"
printf '#!/bin/sh\n"%s" "$@"\nrc=$?\n[ "$1" = show ] && exit 1\nexit $rc\n' "$(command -v git)" > "$WORK/shim/git"
chmod +x "$WORK/shim/git"
d="$(field_repo n8 manifests/ork.json '{"version":"1.0.0","description":"a"}')"
echo '{"version":"1.0.0","description":"b"}' > "$d/manifests/ork.json"; commit_all "$d" "describe"
expect "N8 a git show that fails after printing fails closed" F \
    "$(run_guard "$d" "${HUMAN[@]}" PATH="$WORK/shim:$PATH")"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
