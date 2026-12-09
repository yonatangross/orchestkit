#!/usr/bin/env bash
# Gate: .github/scripts/check-lockfile-coverage.sh (the "Lockfile coverage guard" step of
# Dependency Audit). Every arm but the first builds a throwaway git repo that carries copies of the
# real wiring (the two workflows, heavy-scope.sh, the scan script, renovate.json) plus one bun.lock
# tree, then breaks exactly one thing.
#   control            the real repository, as checked out
#   covered_control    a fixture repo with a tracked, covered mods/x/bun.lock
#   handover_control   a package-lock.json removed since the base, with a bun.lock in its place
#   fault    an UNCOVERED bun.lock: tracked under a path Renovate ignores (vendor/dist/pkg)
#   fault2   renovate.json limits enabledManagers to npm, so no bot reads any bun.lock
#   fault3   the scan step in ci.yml gains an `if:` (it can be skipped)
#   fault4   a binary bun.lockb is tracked (no gate reads it)
#   fault5   renovate.json is gone
#   fault6   a package-lock.json removed since the base with NO bun.lock in its place
#   fault7   heavy-scope.sh no longer owes Dependency Audit to a bun.lock change
#   fault8   a bun.lock with no package.json beside it
#   fault9   the scheduled workflow passes --dir to its scan step
#   fault10  the base ref does not resolve (must be "cannot check", never a pass)
#   fault11  the scan step in ci.yml drops --prove-red (a blind scanner would read clean)
#   fault12  the scheduled wrapper drops --prove-red
#   fault13  the scheduled wrapper narrows its scan call with --dir
#   fault14  the scheduled workflow no longer runs the wrapper at all
#   fault15  renovate.json extends a repository-hosted preset (github>Yonatan-HQ/.github is private
#            and this repository is public under another account: the run would stop)
#   fault16  renovate.json drops its own ignorePaths (config:recommended would skip **/examples/**)
#   (r2, Codex MUST 2) fault17  a bun.lock is tracked under node_modules (both gates used to drop it)
#   (r2, Codex MUST 3) a package.json that MOVED (git rename) while its package-lock.json was deleted:
#   fault18  nothing at the destination holds a lock, an unrelated bun tree remains
#   moved_control    the destination carries a bun.lock
#   deleted_control  the whole tree is deleted (manifest and lock), no rename: a real deletion
#   (r2, Codex SHOULD) the scheduled workflow's two OSV steps must keep `if: always()`:
#   fault19  the scan step lost it      fault20  the install step lost it
#   (r2, Opus SHOULD 3 and the ci.yml comment) none of the three new ci.yml steps may be conditional:
#   fault21  the guard step gains continue-on-error   fault22  the install step gains an `if:`
#   (r2, Codex MUST 4) renovate.json must not claim fix PRs it cannot open:
#   fault23  the description claims update and vulnerability pull requests for a moved tree
#   (r3, Codex round 3) git quotes non-ASCII paths unless told not to; the guard reads them raw:
#   fault25  a package-lock.json tracked under café/node_modules/ (the gate skips node_modules)
#   fault26  café/package-lock.json deleted while café/package.json MOVED, no lock at the destination
#   unicode_control  an accented directory with a manifest and a lock, nothing wrong: stays covered
#   fault27  an npm manifest and its lock moved together into packages/node_modules-tools/: the
#            npm audit scripts skip every path that CONTAINS node_modules, so no gate reads it
#   fault28  a lockfile whose path holds a character git still quotes (a double quote): cannot check
#   retired_control  package.json renamed to a non-manifest name and its lock deleted: a retired package
#   (Devin 4857821145) retired_fixture_control  package.json kept as tests/fixtures/demo/package.json.fixture
#            while its lock is deleted: only a destination named exactly package.json is a move, so a
#            retired package whose manifest lives on as a .fixture file must not need a lock
#   fault29  the same rename to a file named exactly package.json with no lock there: still a move, still red
#   (r4, Codex review of 4727b2e1) the guard and BOTH npm audit scripts must agree on a tree, so one
#   arm reads both sides of the boundary: agree_*_control is the SUM of four exit codes (the guard,
#   audit-whole-tree.sh, audit-gate.sh whole and change mode, each with a stubbed npm audit) and is 0
#   only when all four exit 0:
#   agree_ascii_control    manifest and lock moved together into packages/moved/ (proves the harness)
#   agree_unicode_control  the same move into cafe-accented dir: git quotes it unless told not to, so the
#                          audits could not open a lock the guard had counted as covered
#   fault30  a lock under packages/node_modules-tools/ deleted while its manifest stays: uncovered, as it
#            was on ff9f9eaa (the base inventory must not drop it)
#   nm_deleted_control  the same directory deleted whole (manifest and lock): a real deletion
#   fault31  a manifest renamed into a directory whose name holds a double quote: the tracked-file
#            check refuses it (cannot check) BEFORE the guard reads the rename comparison, so this arm
#            covers that earlier refusal only; the TAB-separated matcher is tested by tabquote_fault
#   (r5, Codex and Opus reviews of 78c0f1f4) CI runs this probe under GITHUB_EVENT_NAME=pull_request,
#   and audit-gate.sh lets the event pick its mode (pull_request is change, anything else is whole,
#   --mode is ignored). The agree_* arms therefore PIN the event per call, push for the whole-mode
#   run and pull_request for the change-mode run, and assert the mode each call selected (a wrong
#   mode adds 1000 to the sum). They give the same result whatever event the caller exports.
#   tabquote_fault    the guard's own reject_quoted_paths on a TAB-separated rename line whose destination
#                     is a quoted path: it must refuse (exit 2). fault31 never reaches the matcher (the
#                     tracked-file check refuses first), so this is the test that does.
#   tabquote_control  the same shape with nothing quoted: it must not refuse (exit 0)
#   fault24  the description no longer says what covers transitive and range-declared dependencies
set -uo pipefail
H="${H:?set by the fault-arms runner}"
REPO="${REPO:?set by the fault-arms runner}"
G="$REPO/.github/scripts/check-lockfile-coverage.sh"
F="$H/fixtures/lockfile-coverage"; rm -rf "$F"; mkdir -p "$F"
# Fixture repos are committed to below: read only a throwaway git config (#4664).
# shellcheck disable=SC1091
source "$REPO/tests/fixtures/git-isolate.sh"
git_isolate "$F"

commit() { git -C "$1" add -A > /dev/null && git -C "$1" -c user.name=fault-arm -c user.email=fault-arm@example.invalid commit -q -m "$2"; }

# make_repo ARM: the real wiring, one npm tree (root) and one bun tree (mods/x), committed.
make_repo() {
  local d="$F/$1"
  mkdir -p "$d/.github/scripts" "$d/.github/workflows" "$d/scripts/ci" "$d/mods/x"
  cp "$REPO/.github/scripts/osv-bun-locks.sh" "$REPO/.github/scripts/osv-bun-scheduled.sh" \
     "$REPO/.github/scripts/check-lockfile-coverage.sh" "$d/.github/scripts/"
  cp "$REPO/.github/workflows/ci.yml" "$REPO/.github/workflows/npm-audit-scheduled.yml" "$d/.github/workflows/"
  cp "$REPO/scripts/ci/heavy-scope.sh" "$d/scripts/ci/"
  cp "$REPO/renovate.json" "$d/renovate.json"
  printf '{"name":"root","version":"1.0.0"}\n' > "$d/package.json"
  printf '{"name":"root","lockfileVersion":3,"packages":{}}\n' > "$d/package-lock.json"
  printf '{"name":"x","version":"1.0.0"}\n' > "$d/mods/x/package.json"
  cp "$REPO/tests/security/fixtures/bun-osv-planted/bun.lock.fixture" "$d/mods/x/bun.lock"
  git init -q "$d"
  commit "$d" base
}

run() { local arm="$1"; shift; bash "$G" --root "$F/$arm" "$@" > "$F/out.$arm.txt" 2>&1; echo $?; }

bash "$G" > "$F/out.control.txt" 2>&1; control_rc=$?

make_repo covered_control
covered_control_rc=$(run covered_control)

make_repo handover_control
printf '{"name":"y","version":"1.0.0"}\n' > "$F/handover_control/package.json"
git -C "$F/handover_control" rm -q package-lock.json
cp "$F/handover_control/mods/x/bun.lock" "$F/handover_control/bun.lock"
commit "$F/handover_control" swap
handover_control_rc=$(run handover_control --base HEAD~1)

make_repo fault
mkdir -p "$F/fault/vendor/dist/pkg"
cp "$F/fault/mods/x/bun.lock" "$F/fault/mods/x/package.json" "$F/fault/vendor/dist/pkg/"
commit "$F/fault" planted
fault_rc=$(run fault)

make_repo fault2
jq '.enabledManagers = ["npm"]' "$REPO/renovate.json" > "$F/fault2/renovate.json"
commit "$F/fault2" planted
fault2_rc=$(run fault2)

make_repo fault3
awk '{print} /^      - name: OSV scan of every bun\.lock$/ {print "        if: github.event_name != '"'"'pull_request'"'"'"}' \
  "$REPO/.github/workflows/ci.yml" > "$F/fault3/.github/workflows/ci.yml"
commit "$F/fault3" planted
fault3_rc=$(run fault3)

make_repo fault4
printf 'binary' > "$F/fault4/mods/x/bun.lockb"
commit "$F/fault4" planted
fault4_rc=$(run fault4)

make_repo fault5
git -C "$F/fault5" rm -q renovate.json
commit "$F/fault5" planted
fault5_rc=$(run fault5)

make_repo fault6
git -C "$F/fault6" rm -q package-lock.json
commit "$F/fault6" planted
fault6_rc=$(run fault6 --base HEAD~1)

make_repo fault7
grep -v -F 'bun.lock|*/bun.lock|bun.lockb' "$REPO/scripts/ci/heavy-scope.sh" > "$F/fault7/scripts/ci/heavy-scope.sh"
commit "$F/fault7" planted
fault7_rc=$(run fault7)

make_repo fault8
git -C "$F/fault8" rm -q mods/x/package.json
commit "$F/fault8" planted
fault8_rc=$(run fault8)

make_repo fault9
sed 's#run: bash .github/scripts/osv-bun-scheduled.sh$#run: bash .github/scripts/osv-bun-scheduled.sh --dir mods#' \
  "$REPO/.github/workflows/npm-audit-scheduled.yml" > "$F/fault9/.github/workflows/npm-audit-scheduled.yml"
commit "$F/fault9" planted
fault9_rc=$(run fault9)

make_repo fault10
fault10_rc=$(run fault10 --base no-such-ref)

make_repo fault11
sed 's#run: bash .github/scripts/osv-bun-locks.sh --prove-red$#run: bash .github/scripts/osv-bun-locks.sh#' \
  "$REPO/.github/workflows/ci.yml" > "$F/fault11/.github/workflows/ci.yml"
commit "$F/fault11" planted
fault11_rc=$(run fault11)

make_repo fault12
# shellcheck disable=SC2016  # the wrapper's literal text
sed 's#bash "$SCAN" --prove-red --summary-out#bash "$SCAN" --summary-out#' \
  "$REPO/.github/scripts/osv-bun-scheduled.sh" > "$F/fault12/.github/scripts/osv-bun-scheduled.sh"
commit "$F/fault12" planted
fault12_rc=$(run fault12)

make_repo fault13
# shellcheck disable=SC2016  # the wrapper's literal text
sed 's#bash "$SCAN" --prove-red --summary-out#bash "$SCAN" --dir mods --prove-red --summary-out#' \
  "$REPO/.github/scripts/osv-bun-scheduled.sh" > "$F/fault13/.github/scripts/osv-bun-scheduled.sh"
commit "$F/fault13" planted
fault13_rc=$(run fault13)

make_repo fault14
grep -v -F 'run: bash .github/scripts/osv-bun-scheduled.sh' "$REPO/.github/workflows/npm-audit-scheduled.yml" \
  > "$F/fault14/.github/workflows/npm-audit-scheduled.yml"
commit "$F/fault14" planted
fault14_rc=$(run fault14)

make_repo fault15
jq '.extends += ["github>Yonatan-HQ/.github"]' "$REPO/renovate.json" > "$F/fault15/renovate.json"
commit "$F/fault15" planted
fault15_rc=$(run fault15)

make_repo fault16
jq 'del(.ignorePaths)' "$REPO/renovate.json" > "$F/fault16/renovate.json"
commit "$F/fault16" planted
fault16_rc=$(run fault16)

# MUST 2: a tracked bun.lock under node_modules.
make_repo fault17
mkdir -p "$F/fault17/mods/x/node_modules/dep"
cp "$F/fault17/mods/x/bun.lock" "$F/fault17/mods/x/node_modules/dep/bun.lock"
commit "$F/fault17" planted
fault17_rc=$(run fault17)

# MUST 3: a moved package. The base commit has root package.json + package-lock.json and the bun
# tree mods/x. Git sees the manifest as a 100% rename to packages/moved/package.json.
make_repo fault18
mkdir -p "$F/fault18/packages/moved"
git -C "$F/fault18" mv package.json packages/moved/package.json
git -C "$F/fault18" rm -q package-lock.json
commit "$F/fault18" moved
fault18_rc=$(run fault18 --base HEAD~1)

make_repo moved_control
mkdir -p "$F/moved_control/packages/moved"
git -C "$F/moved_control" mv package.json packages/moved/package.json
git -C "$F/moved_control" rm -q package-lock.json
cp "$REPO/tests/security/fixtures/bun-osv-planted/bun.lock.fixture" "$F/moved_control/packages/moved/bun.lock"
commit "$F/moved_control" moved
moved_control_rc=$(run moved_control --base HEAD~1)

make_repo deleted_control
git -C "$F/deleted_control" rm -q package.json package-lock.json
commit "$F/deleted_control" deleted
deleted_control_rc=$(run deleted_control --base HEAD~1)

# SHOULD: the scheduled workflow's `if: always()` on both OSV steps.
make_repo fault19
awk '/^      - name: OSV scan of every bun\.lock$/ {print; skip = 1; next} skip && /^        if: always\(\)$/ {skip = 0; next} {print}' \
  "$REPO/.github/workflows/npm-audit-scheduled.yml" > "$F/fault19/.github/workflows/npm-audit-scheduled.yml"
commit "$F/fault19" planted
fault19_rc=$(run fault19)
make_repo fault20
awk '/^      - name: Install osv-scanner \(pinned release, checksum verified\)$/ {print; skip = 1; next} skip && /^        if: always\(\)$/ {skip = 0; next} {print}' \
  "$REPO/.github/workflows/npm-audit-scheduled.yml" > "$F/fault20/.github/workflows/npm-audit-scheduled.yml"
commit "$F/fault20" planted
fault20_rc=$(run fault20)

# Opus SHOULD 3: the other two new ci.yml steps are held to the same rule as the scan step.
make_repo fault21
awk '{print} /^      - name: Lockfile coverage guard \(bun\.lock, Renovate, handover from package-lock\.json\)$/ {print "        continue-on-error: true"}' \
  "$REPO/.github/workflows/ci.yml" > "$F/fault21/.github/workflows/ci.yml"
commit "$F/fault21" planted
fault21_rc=$(run fault21)
make_repo fault22
awk '{print} /^      - name: Install osv-scanner \(pinned release, checksum verified\)$/ && !done {print "        if: github.event_name != '"'"'pull_request'"'"'"; done = 1}' \
  "$REPO/.github/workflows/ci.yml" > "$F/fault22/.github/workflows/ci.yml"
commit "$F/fault22" planted
fault22_rc=$(run fault22)

# MUST 4: the Renovate claims.
make_repo fault23
jq '.description += ["A tree that moves to bun.lock gets its update and vulnerability pull requests from here."]' "$REPO/renovate.json" > "$F/fault23/renovate.json"
commit "$F/fault23" planted
fault23_rc=$(run fault23)
make_repo fault24
jq '.description |= map(select((test("transitive"; "i")) | not))' "$REPO/renovate.json" > "$F/fault24/renovate.json"
commit "$F/fault24" planted
fault24_rc=$(run fault24)

# r3: paths git quotes. The base commit gets an extra tree, the move is the second commit.
add_tree() { # add_tree ARM DIR: a committed npm tree (package.json + package-lock.json) in DIR
  mkdir -p "$F/$1/$2"
  printf '{"name":"%s","version":"1.0.0"}\n' "tree" > "$F/$1/$2/package.json"
  printf '{"name":"tree","lockfileVersion":3,"packages":{}}\n' > "$F/$1/$2/package-lock.json"
  commit "$F/$1" base2
}

make_repo fault25
mkdir -p "$F/fault25/café/node_modules/dep"
printf '{"name":"dep","lockfileVersion":3,"packages":{}}\n' > "$F/fault25/café/node_modules/dep/package-lock.json"
commit "$F/fault25" planted
fault25_rc=$(run fault25)

make_repo fault26
add_tree fault26 café
mkdir -p "$F/fault26/packages/moved"
git -C "$F/fault26" mv café/package.json packages/moved/package.json
git -C "$F/fault26" rm -q café/package-lock.json
commit "$F/fault26" moved
fault26_rc=$(run fault26 --base HEAD~1)

make_repo unicode_control
add_tree unicode_control café
unicode_control_rc=$(run unicode_control --base HEAD)

make_repo fault27
add_tree fault27 other
mkdir -p "$F/fault27/packages/node_modules-tools"
git -C "$F/fault27" mv package.json package-lock.json packages/node_modules-tools/
commit "$F/fault27" moved
fault27_rc=$(run fault27 --base HEAD~1)

make_repo fault28
mkdir -p "$F/fault28/we\"ird"
printf '{"name":"weird","lockfileVersion":3,"packages":{}}\n' > "$F/fault28/we\"ird/package-lock.json"
commit "$F/fault28" planted
fault28_rc=$(run fault28)

make_repo retired_control
mkdir -p "$F/retired_control/packages/moved"
git -C "$F/retired_control" mv package.json packages/moved/manifest.example.json
git -C "$F/retired_control" rm -q package-lock.json
commit "$F/retired_control" retired
retired_control_rc=$(run retired_control --base HEAD~1)

# Devin 4857821145: a manifest kept as a .fixture file (the repo's own fixtures end in package.json.fixture).
make_repo retired_fixture_control
mkdir -p "$F/retired_fixture_control/tests/fixtures/demo"
git -C "$F/retired_fixture_control" mv package.json tests/fixtures/demo/package.json.fixture
git -C "$F/retired_fixture_control" rm -q package-lock.json
commit "$F/retired_fixture_control" retired
retired_fixture_control_rc=$(run retired_fixture_control --base HEAD~1)

make_repo fault29
mkdir -p "$F/fault29/tests/fixtures/demo"
git -C "$F/fault29" mv package.json tests/fixtures/demo/package.json
git -C "$F/fault29" rm -q package-lock.json
commit "$F/fault29" moved
fault29_rc=$(run fault29 --base HEAD~1)

# r4: one check that reads both sides of the boundary. The audits are the real scripts, run against
# the fixture with a stub standing in for npm audit (one clean package per lockfile).
cat > "$F/stub-audit.sh" <<'STUB'
#!/usr/bin/env bash
printf '{"auditReportVersion":2,"vulnerabilities":{},"metadata":{"vulnerabilities":{"info":0,"low":0,"moderate":0,"high":0,"critical":0,"total":0},"dependencies":{"prod":1,"dev":0,"optional":0,"peer":0,"peerOptional":0,"total":1}}}\n'
exit 0
STUB
chmod 755 "$F/stub-audit.sh"
# agree ARM: the SUM of the guard's and the three audit runs' exit codes on one fixture (0 = all agree).
# The fixture has no origin/main and no pull request. audit-gate.sh picks its mode from the event, so
# each call PINS the event it wants (push is whole mode, pull_request is change mode) and the rest of
# the CI environment is dropped; the change-mode call names its base with --base.
agree() {
  local arm="$1" g w gw gc mode_w mode_c wrong=0
  local -a base_env=(env -u GITHUB_BASE_REF -u ORK_AUDIT_MODE -u ORK_AUDIT_BASE -u ORK_COVERAGE_BASE "ORK_AUDIT_WRAPPER=$F/stub-audit.sh")
  local -a whole_env=("${base_env[@]}" GITHUB_EVENT_NAME=push)
  local -a change_env=("${base_env[@]}" GITHUB_EVENT_NAME=pull_request)
  mode_w="$("${whole_env[@]}" bash "$REPO/.github/scripts/audit-gate.sh" --mode whole --print-mode --root "$F/$arm" 2> /dev/null)"
  mode_c="$("${change_env[@]}" bash "$REPO/.github/scripts/audit-gate.sh" --mode change --print-mode --root "$F/$arm" 2> /dev/null)"
  [ "$mode_w" = whole ] || wrong=$((wrong + 1000))
  [ "$mode_c" = change ] || wrong=$((wrong + 1000))
  "${whole_env[@]}" bash "$G" --root "$F/$arm" --base HEAD~1 > "$F/out.$arm.txt" 2>&1; g=$?
  "${whole_env[@]}" bash "$REPO/.github/scripts/audit-whole-tree.sh" --root "$F/$arm" > "$F/out.$arm.whole.txt" 2>&1; w=$?
  "${whole_env[@]}" bash "$REPO/.github/scripts/audit-gate.sh" --mode whole --root "$F/$arm" > "$F/out.$arm.gatew.txt" 2>&1; gw=$?
  "${change_env[@]}" bash "$REPO/.github/scripts/audit-gate.sh" --mode change --base HEAD~1 --root "$F/$arm" > "$F/out.$arm.gatec.txt" 2>&1; gc=$?
  echo $((g + w + gw + gc + wrong))
}

make_repo agree_ascii_control
mkdir -p "$F/agree_ascii_control/packages/moved"
git -C "$F/agree_ascii_control" mv package.json package-lock.json packages/moved/
commit "$F/agree_ascii_control" moved
agree_ascii_control_rc=$(agree agree_ascii_control)

make_repo agree_unicode_control
mkdir -p "$F/agree_unicode_control/café"
git -C "$F/agree_unicode_control" mv package.json package-lock.json café/
commit "$F/agree_unicode_control" moved
agree_unicode_control_rc=$(agree agree_unicode_control)

make_repo fault30
add_tree fault30 packages/node_modules-tools
git -C "$F/fault30" rm -q packages/node_modules-tools/package-lock.json
commit "$F/fault30" lock-deleted
fault30_rc=$(run fault30 --base HEAD~1)

make_repo nm_deleted_control
add_tree nm_deleted_control packages/node_modules-tools
git -C "$F/nm_deleted_control" rm -q packages/node_modules-tools/package.json packages/node_modules-tools/package-lock.json
commit "$F/nm_deleted_control" tree-deleted
nm_deleted_control_rc=$(run nm_deleted_control --base HEAD~1)

make_repo fault31
mkdir -p "$F/fault31/we\"ird"
git -C "$F/fault31" mv package.json "we\"ird/package.json"
git -C "$F/fault31" rm -q package-lock.json
commit "$F/fault31" moved
fault31_rc=$(run fault31 --base HEAD~1)

# r5: the guard's own reject_quoted_paths, extracted from the guard so a change to it is what is tested,
# run on a TAB-separated name-status line. GNU grep (the CI runner) does not read \t in an ERE as a TAB,
# so a matcher written that way misses the tab-separated destination and this arm goes red there.
tab_probe() { # tab_probe FILE: 2 when the matcher refuses the file, 0 when it lets it through
  bash -c 'cannot() { exit 2; }; eval "$(sed -n "/^reject_quoted_paths()/,/^}/p" "$1")"; reject_quoted_paths "$2" probe' _ "$G" "$1"
  echo $?
}
printf 'R100\told/package.json\t"we\\"ird/package.json"\n' > "$F/tab-quoted.txt"
printf 'R100\told/package.json\tnew/package.json\n' > "$F/tab-plain.txt"
tabquote_fault_rc=$(tab_probe "$F/tab-quoted.txt")
tabquote_control_rc=$(tab_probe "$F/tab-plain.txt")

# A planted fault that did not change the file proves nothing: say so instead of passing by luck.
planted=ok
cmp -s "$REPO/.github/workflows/ci.yml" "$F/fault3/.github/workflows/ci.yml" && planted=fault3-not-planted
cmp -s "$REPO/scripts/ci/heavy-scope.sh" "$F/fault7/scripts/ci/heavy-scope.sh" && planted=fault7-not-planted
cmp -s "$REPO/.github/workflows/npm-audit-scheduled.yml" "$F/fault9/.github/workflows/npm-audit-scheduled.yml" && planted=fault9-not-planted
cmp -s "$REPO/.github/workflows/ci.yml" "$F/fault11/.github/workflows/ci.yml" && planted=fault11-not-planted
cmp -s "$REPO/.github/scripts/osv-bun-scheduled.sh" "$F/fault12/.github/scripts/osv-bun-scheduled.sh" && planted=fault12-not-planted
cmp -s "$REPO/.github/scripts/osv-bun-scheduled.sh" "$F/fault13/.github/scripts/osv-bun-scheduled.sh" && planted=fault13-not-planted
cmp -s "$REPO/.github/workflows/npm-audit-scheduled.yml" "$F/fault14/.github/workflows/npm-audit-scheduled.yml" && planted=fault14-not-planted
cmp -s "$REPO/.github/workflows/npm-audit-scheduled.yml" "$F/fault19/.github/workflows/npm-audit-scheduled.yml" && planted=fault19-not-planted
cmp -s "$REPO/.github/workflows/npm-audit-scheduled.yml" "$F/fault20/.github/workflows/npm-audit-scheduled.yml" && planted=fault20-not-planted
cmp -s "$REPO/.github/workflows/ci.yml" "$F/fault21/.github/workflows/ci.yml" && planted=fault21-not-planted
cmp -s "$REPO/.github/workflows/ci.yml" "$F/fault22/.github/workflows/ci.yml" && planted=fault22-not-planted
cmp -s "$REPO/renovate.json" "$F/fault23/renovate.json" && planted=fault23-not-planted
cmp -s "$REPO/renovate.json" "$F/fault24/renovate.json" && planted=fault24-not-planted
planted_control=0
[ "$planted" = ok ] || planted_control=1

for a in control covered_control handover_control moved_control deleted_control unicode_control retired_control retired_fixture_control nm_deleted_control agree_ascii_control agree_unicode_control tabquote_control tabquote_fault fault29 fault30 fault31 fault25 fault26 fault27 fault28 fault17 fault18 fault19 fault20 fault21 fault22 fault23 fault24 fault fault2 fault3 fault4 fault5 fault6 fault7 fault8 fault9 fault10 fault11 fault12 fault13 fault14 fault15 fault16; do
  echo "--- $a:"; grep -E '✗|RESULT' "$F/out.$a.txt" | head -4
done >&2

printf 'RESULT gate=%s control=%s covered_control=%s handover_control=%s moved_control=%s deleted_control=%s unicode_control=%s retired_control=%s retired_fixture_control=%s nm_deleted_control=%s agree_ascii_control=%s agree_unicode_control=%s tabquote_control=%s planted_control=%s fault=%s fault2=%s fault3=%s fault4=%s fault5=%s fault6=%s fault7=%s fault8=%s fault9=%s fault10=%s fault11=%s fault12=%s fault13=%s fault14=%s fault15=%s fault16=%s fault17=%s fault18=%s fault19=%s fault20=%s fault21=%s fault22=%s fault23=%s fault24=%s fault25=%s fault26=%s fault27=%s fault28=%s fault29=%s fault30=%s fault31=%s tabquote_fault=%s planted=%s\n' \
  lockfile-coverage "$control_rc" "$covered_control_rc" "$handover_control_rc" "$moved_control_rc" "$deleted_control_rc" "$unicode_control_rc" "$retired_control_rc" "$retired_fixture_control_rc" "$nm_deleted_control_rc" "$agree_ascii_control_rc" "$agree_unicode_control_rc" "$tabquote_control_rc" "$planted_control" \
  "$fault_rc" "$fault2_rc" "$fault3_rc" "$fault4_rc" "$fault5_rc" "$fault6_rc" "$fault7_rc" "$fault8_rc" \
  "$fault9_rc" "$fault10_rc" "$fault11_rc" "$fault12_rc" "$fault13_rc" "$fault14_rc" "$fault15_rc" "$fault16_rc" \
  "$fault17_rc" "$fault18_rc" "$fault19_rc" "$fault20_rc" "$fault21_rc" "$fault22_rc" "$fault23_rc" "$fault24_rc" \
  "$fault25_rc" "$fault26_rc" "$fault27_rc" "$fault28_rc" "$fault29_rc" "$fault30_rc" "$fault31_rc" "$tabquote_fault_rc" "$planted"
