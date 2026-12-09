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

# A planted fault that did not change the file proves nothing: say so instead of passing by luck.
planted=ok
cmp -s "$REPO/.github/workflows/ci.yml" "$F/fault3/.github/workflows/ci.yml" && planted=fault3-not-planted
cmp -s "$REPO/scripts/ci/heavy-scope.sh" "$F/fault7/scripts/ci/heavy-scope.sh" && planted=fault7-not-planted
cmp -s "$REPO/.github/workflows/npm-audit-scheduled.yml" "$F/fault9/.github/workflows/npm-audit-scheduled.yml" && planted=fault9-not-planted
cmp -s "$REPO/.github/workflows/ci.yml" "$F/fault11/.github/workflows/ci.yml" && planted=fault11-not-planted
cmp -s "$REPO/.github/scripts/osv-bun-scheduled.sh" "$F/fault12/.github/scripts/osv-bun-scheduled.sh" && planted=fault12-not-planted
cmp -s "$REPO/.github/scripts/osv-bun-scheduled.sh" "$F/fault13/.github/scripts/osv-bun-scheduled.sh" && planted=fault13-not-planted
cmp -s "$REPO/.github/workflows/npm-audit-scheduled.yml" "$F/fault14/.github/workflows/npm-audit-scheduled.yml" && planted=fault14-not-planted
planted_control=0
[ "$planted" = ok ] || planted_control=1

for a in control covered_control handover_control fault fault2 fault3 fault4 fault5 fault6 fault7 fault8 fault9 fault10 fault11 fault12 fault13 fault14 fault15 fault16; do
  echo "--- $a:"; grep -E '✗|RESULT' "$F/out.$a.txt" | head -4
done >&2

printf 'RESULT gate=%s control=%s covered_control=%s handover_control=%s planted_control=%s fault=%s fault2=%s fault3=%s fault4=%s fault5=%s fault6=%s fault7=%s fault8=%s fault9=%s fault10=%s fault11=%s fault12=%s fault13=%s fault14=%s fault15=%s fault16=%s planted=%s\n' \
  lockfile-coverage "$control_rc" "$covered_control_rc" "$handover_control_rc" "$planted_control" \
  "$fault_rc" "$fault2_rc" "$fault3_rc" "$fault4_rc" "$fault5_rc" "$fault6_rc" "$fault7_rc" "$fault8_rc" \
  "$fault9_rc" "$fault10_rc" "$fault11_rc" "$fault12_rc" "$fault13_rc" "$fault14_rc" "$fault15_rc" "$fault16_rc" "$planted"
