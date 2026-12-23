#!/usr/bin/env bash
# Release bundles inherited from main (merge or plain tip restore) must pass.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GUARD="$ROOT/bin/git-hooks/release-dist-paths.sh"
# counted, never typed; a failing check exits at once
PASSED=0
pass() { echo "PASS: $1"; PASSED=$((PASSED + 1)); }
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ork-release-dist.XXXXXX")
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q
git config user.email fixture@example.invalid
git config user.name Fixture
git config commit.gpgsign false
mkdir -p src/hooks/dist plugins/ork-guards/hooks/dist
printf old > src/hooks/dist/bundle.mjs
printf old > plugins/ork-guards/hooks/dist/bundle.mjs
git add .
git commit -qm base
base=$(git rev-parse HEAD)
printf release > src/hooks/dist/bundle.mjs
printf release > plugins/ork-guards/hooks/dist/bundle.mjs
git add .
git commit -qm release
release=$(git rev-parse HEAD)
git update-ref refs/remotes/origin/main "$release"
git reset -q --hard "$base"
git read-tree "$release"
paths=$'src/hooks/dist/bundle.mjs\nplugins/ork-guards/hooks/dist/bundle.mjs'
check() {
  local expected="$1" label="$2" actual
  actual=$(bash "$GUARD")  # the helper reads the staged list itself
  [[ "$actual" == "$expected" ]] || { echo "FAIL: $label"; exit 1; }
  pass "$label"
}
# #4300: restore commit with no MERGE_HEAD must pass when index equals origin/main.
check '' 'plain restore matching origin/main tip allowed'
printf feature > src/hooks/dist/bundle.mjs
git add src/hooks/dist/bundle.mjs
check 'src/hooks/dist/bundle.mjs' 'authored dist change refused without MERGE_HEAD'
git read-tree "$release"
printf '%s\n' "$release" > .git/MERGE_HEAD
check '' 'unchanged incoming main bundles allowed'
printf feature > src/hooks/dist/bundle.mjs
git add src/hooks/dist/bundle.mjs
check 'src/hooks/dist/bundle.mjs' 'feature modification during merge rejected'
git read-tree "$release"
printf '%s\n' "$base" > .git/MERGE_HEAD
printf other > src/hooks/dist/bundle.mjs
printf other > plugins/ork-guards/hooks/dist/bundle.mjs
git add src/hooks/dist/bundle.mjs plugins/ork-guards/hooks/dist/bundle.mjs
check "$paths" 'index must match incoming parent or origin/main tip'
printf '%s\n' "$release" > .git/MERGE_HEAD
git read-tree "$release"
git update-ref refs/remotes/origin/main "$base"
check "$paths" 'non-main merge bundles rejected'
# only an unrelated file staged: the helper reads the index, so it lists nothing
git reset -q --hard HEAD
rm -f .git/MERGE_HEAD
mkdir -p docs
printf page > docs/example.html
git add docs/example.html
[[ -z "$(bash "$GUARD")" ]]
pass 'unrelated paths ignored'

# Orphan bundles: only the DELETION of a bundle nothing builds is allowed.
git reset -q --hard "$release"
rm -f .git/MERGE_HEAD
mkdir -p src/hooks scripts/ci
cp "$ROOT/scripts/ci/hook-bundle-names.sh" scripts/ci/
printf '{"pretool": "./a.ts"}\n' > src/hooks/bundles.json
printf built > src/hooks/dist/pretool.mjs
printf stale > src/hooks/dist/lifecycle.mjs
git add -A
git commit -qm 'orphan fixture'
git update-ref refs/remotes/origin/main HEAD
git rm -q src/hooks/dist/lifecycle.mjs
paths='src/hooks/dist/lifecycle.mjs'
check '' 'deleting an orphan bundle allowed'
git rm -q src/hooks/dist/pretool.mjs
paths='src/hooks/dist/pretool.mjs'
check "$paths" 'deleting a built bundle refused'
# an UNSTAGED inventory edit must not influence the staged check
printf '{"posttool": "./b.ts"}\n' > src/hooks/bundles.json
check "$paths" 'unstaged inventory edit does not unprotect a built bundle'
# a STAGED one must not either: the base still builds pretool
git add src/hooks/bundles.json
check "$paths" 'staged inventory drop does not unprotect a bundle the base builds'
printf 'not json' > src/hooks/bundles.json
git add src/hooks/bundles.json
paths=$'src/hooks/dist/lifecycle.mjs\nsrc/hooks/dist/pretool.mjs'
check "$paths" 'unreadable staged inventory fails closed'
git reset -q --hard HEAD
accent="src/hooks/dist/$(printf '\303\251').mjs"
printf x > "$accent"
git add "$accent"
paths="$accent"
check "$paths" 'a non-ASCII bundle name is listed literally'

# Only removal of the retired tree is allowed, and only after the split.
git reset -q --hard HEAD
mkdir -p plugins/ork/hooks/dist
printf old > plugins/ork/hooks/dist/pretool.mjs
printf registry > plugins/ork/hooks/hooks.json
git add plugins
git commit -qm 'legacy bundle fixture'
git update-ref refs/remotes/origin/main HEAD
git rm -q plugins/ork/hooks/dist/pretool.mjs
check 'plugins/ork/hooks/dist/pretool.mjs' 'refuse removal while the old plugin is active'
git rm -q plugins/ork/hooks/hooks.json
check 'plugins/ork/hooks/dist/pretool.mjs' 'refuse removal without the opt-in registry'
printf registry > plugins/ork-guards/hooks/hooks.json
git add plugins/ork-guards/hooks/hooks.json
check '' 'allow removal of the retired plugin runtime'
mkdir -p plugins/ork/hooks/dist
printf changed > plugins/ork/hooks/dist/pretool.mjs
git add plugins/ork/hooks/dist/pretool.mjs
check 'plugins/ork/hooks/dist/pretool.mjs' 'refuse changes to the old runtime'

printf added > plugins/ork/hooks/dist/extra.mjs
git add plugins/ork/hooks/dist/extra.mjs
check $'plugins/ork/hooks/dist/extra.mjs\nplugins/ork/hooks/dist/pretool.mjs' 'refuse additions to the old runtime'

# Exercise the installed pre-commit hook in a minimal repository. The helper
# is intentionally replaced for each case so the hook must distinguish a
# helper failure from an empty successful result.
HOOK="$ROOT/bin/git-hooks/pre-commit"
hook_fixture=$(mktemp -d "${TMPDIR:-/tmp}/ork-pre-commit-release-dist.XXXXXX")
trap 'rm -rf "$fixture" "$hook_fixture"' EXIT
mkdir -p "$hook_fixture/bin/git-hooks" "$hook_fixture/docs"
cp "$HOOK" "$hook_fixture/bin/git-hooks/pre-commit"
chmod +x "$hook_fixture/bin/git-hooks/pre-commit"
cd "$hook_fixture"
git init -q
git config user.email fixture@example.invalid
git config user.name Fixture
git config commit.gpgsign false
printf fixture > docs/example.txt
git add docs/example.txt

run_pre_commit() {
  set +e
  env -u ORK_DIST_COMMIT "$hook_fixture/bin/git-hooks/pre-commit" > "$hook_fixture/pre-commit.out" 2>&1
  PRE_COMMIT_STATUS=$?
  set -e
}

write_helper() {
  printf '%s\n' '#!/usr/bin/env bash' "$1" > "$hook_fixture/bin/git-hooks/release-dist-paths.sh"
  chmod +x "$hook_fixture/bin/git-hooks/release-dist-paths.sh"
}

rm -f "$hook_fixture/bin/git-hooks/release-dist-paths.sh"
run_pre_commit
[[ "$PRE_COMMIT_STATUS" -eq 1 ]]
grep -Fq 'release-dist-paths.sh exited 127' "$hook_fixture/pre-commit.out"
grep -Fq 'Pre-commit validation FAILED with 1 error(s)' "$hook_fixture/pre-commit.out"
pass 'missing helper rejects commit with exit status 127'

write_helper 'exit 42'
run_pre_commit
[[ "$PRE_COMMIT_STATUS" -eq 1 ]]
grep -Fq 'release-dist-paths.sh exited 42' "$hook_fixture/pre-commit.out"
grep -Fq 'Pre-commit validation FAILED with 1 error(s)' "$hook_fixture/pre-commit.out"
pass 'empty-output helper error rejects commit'

write_helper 'exit 0'
run_pre_commit
[[ "$PRE_COMMIT_STATUS" -eq 0 ]]
grep -Fq 'Pre-commit validation passed' "$hook_fixture/pre-commit.out"
pass 'empty successful helper allows commit'

write_helper "printf '%s\\n' 'src/hooks/dist/bundle.mjs'"
run_pre_commit
[[ "$PRE_COMMIT_STATUS" -eq 1 ]]
grep -Fq 'Hook bundles are release-owned' "$hook_fixture/pre-commit.out"
grep -Fq 'src/hooks/dist/bundle.mjs' "$hook_fixture/pre-commit.out"
pass 'successful helper output rejects forbidden bundles'

echo "Passed: $PASSED  Failed: 0"
