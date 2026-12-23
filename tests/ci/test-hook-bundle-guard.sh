#!/usr/bin/env bash
# Test: the "Check hook bundles are release-owned (#3578)" step in ci.yml
# compares the PR against the CURRENT base tip, not the event's frozen
# base.sha, and skips dist paths whose content is inherited from main.
#
# The step body is lifted LIVE from the workflow YAML by step name (same
# extract_step pattern as test-workflow-step-fault-arms.sh), so this test
# drifts with the shipped step rather than with a pasted copy.
#
# Fixture shape, the real bug this guards:
#   main@v1 -> PR fork -> main rebuilds bundles (v2) -> merge ref
#   diff(frozen base.sha v1, merge ref) on dist/ showed v2 vs v1: RED for a PR
#   that never touched bundles, and the printed remedy (checkout BASE_SHA)
#   would have REVERTED the newer bundles. diff(merge-base vs current tip,
#   merge ref) is empty: GREEN.
#
# Arms:
#   A. PR built before main's bundle rebuild, merge-ref checkout  -> pass
#   B. PR that edits dist itself, merge-ref checkout              -> fail
#   C. PR head carries dist bytes identical to current main tip   -> pass
#      (inherited, not authored: the #4277 exception applied to CI)
#   D. Same authored edit on a head-only checkout                 -> fail
#   E. Depth-1 clone of the merge ref (the actions/checkout shape):
#      no origin/main ref, no shared history; unshallow must recover -> pass
#   F. Same shallow shape with an authored dist edit              -> fail
#   G. PR deletes an orphan bundle (nothing builds it)            -> pass
#   H. PR deletes a bundle the build produces                     -> fail
#   I. PR deletes an orphan and also edits another bundle         -> fail
#   J. PR deletes an orphan and its head inventory is unreadable  -> fail
#   K. PR drops pretool from the inventory and deletes it         -> fail
#   L. PR deletes an orphan its own head inventory still lists    -> fail
#   M. PR adds a bundle with a non-ASCII or a tab in its name     -> fail
#   N. PR renames a built bundle                                  -> fail
#   O. Base with no bundles.json (legacy config): orphan delete   -> pass
#   P. Legacy base with an entry the parser cannot read           -> fail
#   Q. Head inventory that is not one flat object of names        -> fail
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CI_YML="$REPO_ROOT/.github/workflows/ci.yml"

echo "=== hook bundle release-owned guard (fixture repo) ==="
echo ""

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-bundle-guard.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

# extract_step <yml> <step name> -> prints the dedented `run: |` body.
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
        state == 1 && $0 ~ /^ *- name: / { exit }
        state == 2 {
            if ($0 ~ /^ *$/) { print ""; next }
            if (indent($0) <= runind) exit
            print substr($0, runind + 3)
        }
    ' "$1"
}

extract_step "$CI_YML" "Check hook bundles are release-owned (#3578)" > "$WORK/step.sh"
if [[ ! -s "$WORK/step.sh" ]]; then
    bad "could not extract the step body from ci.yml (step renamed?)"
    echo ""; echo "  $PASS passed, $FAIL failed"; exit 1
fi

# --- fixture: bare remote + clone -------------------------------------------
REMOTE="$WORK/remote.git"
CLONE="$WORK/clone"
git init --quiet --bare "$REMOTE"
git clone --quiet "$REMOTE" "$CLONE"
cd "$CLONE"
git config user.email "fixture@test" && git config user.name "fixture"
git config commit.gpgsign false
git checkout --quiet -b main

mkdir -p src/hooks/dist plugins/ork-guards/hooks/dist scripts/ci
# The step asks scripts/ci/hook-bundle-names.sh which bundles the build makes.
cp "$REPO_ROOT/scripts/ci/hook-bundle-names.sh" scripts/ci/
printf '{"pretool": "./a.ts"}\n' > src/hooks/bundles.json
echo "built-v1" > src/hooks/dist/pretool.mjs
echo "built-v1" > plugins/ork-guards/hooks/dist/pretool.mjs
echo "stale" > src/hooks/dist/lifecycle.mjs
echo "stale" > plugins/ork-guards/hooks/dist/lifecycle.mjs
echo "bundle-v1" > src/hooks/dist/bundle.mjs
echo "bundle-v1" > plugins/ork-guards/hooks/dist/bundle.mjs
echo "app" > src/app.ts
git add -A && git commit --quiet -m "v1"
git push --quiet origin main
V1=$(git rev-parse HEAD)

# run_guard <dir> <expected-rc> <label>: runs the lifted step in <dir> at its
# current HEAD with the feature-PR env. Every case gets a temp folder of its own,
# which must be empty after a pass and after a refusal.
run_guard() {
    local dir="$1" want="$2" label="$3" rc=0 step_tmp left
    step_tmp="$(mktemp -d "$WORK/step.XXXXXX")"
    ( cd "$dir" && env TMPDIR="$step_tmp" HEAD_REF=feat-x BASE_REF="${GUARD_BASE:-main}" GH_TOKEN= bash -e "$WORK/step.sh" ) \
        > "$WORK/out.txt" 2>&1 || rc=$?
    left="$(ls -A "$step_tmp")"
    if [[ -n "$left" ]]; then
        bad "$label: the step left $left in the temp folder"
    fi
    if [[ "$rc" -eq "$want" ]]; then
        ok "$label (rc=$rc)"
    else
        bad "$label (rc=$rc, wanted $want)"
        sed 's/^/      /' "$WORK/out.txt" | tail -8
    fi
}

# --- A: main rebuilds bundles after the PR forked; merge-ref HEAD -----------
git checkout --quiet -b feat-x "$V1"
echo "feature" >> src/app.ts
git add -A && git commit --quiet -m "pr change"
PR_HEAD_A=$(git rev-parse HEAD)

git checkout --quiet main
echo "bundle-v2" > src/hooks/dist/bundle.mjs
echo "bundle-v2" > plugins/ork-guards/hooks/dist/bundle.mjs
git add -A && git commit --quiet -m "bundle rebuild on main"
git push --quiet origin main

# GitHub's pull_request checkout is the merge ref: base tip merged with head.
git checkout --quiet -b merge-ref
git merge --quiet --no-ff -m "merge" "$PR_HEAD_A"
run_guard "$CLONE" 0 "A: PR predates main's bundle rebuild (frozen base.sha used to red this)"

# --- B: PR that authors a dist edit stays red --------------------------------
git checkout --quiet -b feat-y "$V1"
echo "hacked" > src/hooks/dist/extra.mjs
git add -A && git commit --quiet -m "pr edits dist"
PR_HEAD_B=$(git rev-parse HEAD)
git checkout --quiet -b merge-ref-b main
git merge --quiet --no-ff -m "merge" "$PR_HEAD_B"
run_guard "$CLONE" 1 "B: authored dist change on the merge ref"
if ! grep -q "src/hooks/dist/extra.mjs" "$WORK/out.txt"; then
    bad "B: error output did not name the authored file"
else
    ok "B: error output names the authored file"
fi

# --- C: head carries dist bytes identical to current main tip ----------------
# PR head (not the merge ref) committed bundles that byte-match main's v2:
# authored relative to the v1 fork point, inherited relative to the tip.
git checkout --quiet -b feat-z "$V1"
echo "bundle-v2" > src/hooks/dist/bundle.mjs
echo "bundle-v2" > plugins/ork-guards/hooks/dist/bundle.mjs
git add -A && git commit --quiet -m "pr built bundles matching main"
git checkout --quiet feat-z   # HEAD = PR head, head-only checkout shape
run_guard "$CLONE" 0 "C: dist identical to current base tip is inherited, not authored"

# --- D: authored edit on a head-only checkout still reds ---------------------
git checkout --quiet feat-y
run_guard "$CLONE" 1 "D: authored dist change on a head-only checkout"

# --- E/F: depth-1 clone, the actions/checkout default shape ------------------
# The real job runs on fetch-depth:1: no origin/<base> ref exists and the
# shallow boundary leaves no common ancestor, so merge-base exits 1 with no
# output unless the step unshallows. First shipped version red-ed every PR
# this way (silent exit 1, zero log output).
git push --quiet origin merge-ref:refs/heads/pr-merge-e
git push --quiet origin feat-y
SHALLOW="$WORK/shallow"
git clone --quiet --depth=1 "file://$REMOTE" "$SHALLOW" -b pr-merge-e
run_guard "$SHALLOW" 0 "E: depth-1 merge-ref clone unshallows and greens"
SHALLOW_B="$WORK/shallow-b"
git clone --quiet --depth=1 "file://$REMOTE" "$SHALLOW_B" -b feat-y
run_guard "$SHALLOW_B" 1 "F: depth-1 head-only clone, authored dist still reds"

# --- G..J: deletions -----------------------------------------------------------
# pr_branch <name>: a fresh branch off the current base tip
pr_branch() { git checkout --quiet -f -B "$1" origin/main; git clean -qfd; }

pr_branch del-orphan
git rm -q src/hooks/dist/lifecycle.mjs plugins/ork-guards/hooks/dist/lifecycle.mjs
git commit --quiet -m "remove orphan bundle"
run_guard "$CLONE" 0 "G: deleting an orphan bundle is not a bundle rewrite"
if grep -q "Orphan bundle removed: src/hooks/dist/lifecycle.mjs" "$WORK/out.txt"; then
    ok "G: output names the removed orphan"
else
    bad "G: output did not name the removed orphan"
fi

pr_branch del-built
git rm -q src/hooks/dist/pretool.mjs
git commit --quiet -m "remove a built bundle"
run_guard "$CLONE" 1 "H: deleting a bundle the build produces still reds"

pr_branch del-and-edit
git rm -q src/hooks/dist/lifecycle.mjs
echo "hacked" > src/hooks/dist/pretool.mjs
git add -A && git commit --quiet -m "orphan removal plus an authored edit"
run_guard "$CLONE" 1 "I: an authored edit still reds beside an orphan removal"

pr_branch del-no-names
git rm -q src/hooks/dist/lifecycle.mjs
echo "not json" > src/hooks/bundles.json
git add -A && git commit --quiet -m "orphan removal with an unreadable head inventory"
run_guard "$CLONE" 1 "J: unreadable head inventory fails closed"

pr_branch drop-built
printf '{"posttool": "./b.ts"}\n' > src/hooks/bundles.json
git rm -q src/hooks/dist/pretool.mjs plugins/ork-guards/hooks/dist/pretool.mjs
git add -A && git commit --quiet -m "drop pretool from the inventory and delete it"
run_guard "$CLONE" 1 "K: the base inventory still protects a bundle the head dropped"

pr_branch still-listed
printf '{"pretool": "./a.ts", "lifecycle": "./c.ts"}\n' > src/hooks/bundles.json
git rm -q src/hooks/dist/lifecycle.mjs
git add -A && git commit --quiet -m "delete a bundle the head still lists"
run_guard "$CLONE" 1 "L: the head inventory must agree the bundle is obsolete"

pr_branch odd-accent
printf x > "src/hooks/dist/$(printf '\303\251').mjs"
git add -A && git commit --quiet -m "add a non-ASCII bundle name"
run_guard "$CLONE" 1 "M: a non-ASCII bundle name added is authored"
pr_branch odd-tab
printf x > "src/hooks/dist/$(printf 'a\tb').mjs"
git add -A && git commit --quiet -m "add a tab bundle name"
run_guard "$CLONE" 1 "M: a bundle name with a tab added is authored"

pr_branch renamed
git mv src/hooks/dist/pretool.mjs src/hooks/dist/retired.mjs
git commit --quiet -m "rename a built bundle"
run_guard "$CLONE" 1 "N: renaming a built bundle reds on both sides"
if grep -qx "src/hooks/dist/pretool.mjs" "$WORK/out.txt" && grep -qx "src/hooks/dist/retired.mjs" "$WORK/out.txt"; then
    ok "N: both sides of the rename are named"
else
    bad "N: output did not name both sides of the rename"
fi

# --- O/P: a base from before bundles.json ----------------------------------
pr_branch legacy-base
git rm -q src/hooks/bundles.json
printf 'const entryPoints = {\n  %s\n};\n' "'pretool': './a.ts', // quoted key" > src/hooks/esbuild.config.mjs
git add -A && git commit --quiet -m "legacy base"
git push --quiet origin HEAD:refs/heads/legacy
git checkout --quiet -b from-legacy
git rm -q src/hooks/dist/lifecycle.mjs
printf '{"pretool": "./a.ts"}\n' > src/hooks/bundles.json
git add -A && git commit --quiet -m "orphan removal on a legacy base"
GUARD_BASE=legacy run_guard "$CLONE" 0 "O: a legacy base inventory (quoted key) is read and allows the orphan"

pr_branch legacy-broken
git rm -q src/hooks/bundles.json
printf 'const entryPoints = {\n  pretool: "./a.ts",\n  ...extra,\n};\n' > src/hooks/esbuild.config.mjs
git add -A && git commit --quiet -m "legacy base with an unreadable entry"
git push --quiet origin HEAD:refs/heads/legacy-broken
git checkout --quiet -b from-legacy-broken
git rm -q src/hooks/dist/lifecycle.mjs
printf '{"pretool": "./a.ts"}\n' > src/hooks/bundles.json
git add -A && git commit --quiet -m "orphan removal on a broken legacy base"
GUARD_BASE=legacy-broken run_guard "$CLONE" 1 "P: an incomplete base inventory is rejected, not partly used"

# K again, in the legacy format both sides of the transition can use: the head drops
# pretool from esbuild.config.mjs and deletes the bundle.
git checkout --quiet -f -B legacy-drop origin/legacy
git clean -qfd
printf 'const entryPoints = {\n  posttool: "./b.ts",\n};\n' > src/hooks/esbuild.config.mjs
git rm -q src/hooks/dist/pretool.mjs plugins/ork-guards/hooks/dist/pretool.mjs
git add -A && git commit --quiet -m "head drops pretool and deletes it, legacy config"
GUARD_BASE=legacy run_guard "$CLONE" 1 "K2: legacy config, head drops pretool and deletes it"

# --- Q: inventory shapes the build would not accept -----------------------
n=0
for shape in '{}' '[]' '{"pretool": "./a.ts"}{"posttool": "./b.ts"}' '{"bad name": "./a.ts"}' '{"pretool": 1}'; do
    n=$((n + 1))
    pr_branch "shape-$n"
    git rm -q src/hooks/dist/lifecycle.mjs
    printf '%s\n' "$shape" > src/hooks/bundles.json
    git add -A && git commit --quiet -m "bad inventory shape $n"
    run_guard "$CLONE" 1 "Q: inventory $shape is rejected"
done

echo ""
echo "  $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
