#!/usr/bin/env bash
# Gate: .github/scripts/osv-bun-locks.sh (the "OSV scan of every bun.lock" step of Dependency Audit
# and of the scheduled audit), and the installer beside it. Offline: a stub stands in for
# osv-scanner through the ORK_OSV_SCANNER seam and writes canned reports, chosen by STUB_MODE. The
# stub always answers red for the planted control lock unless the mode is "blind".
#   control          one tracked bun.lock, a clean report, the planted control red
#   nolock_control   no bun.lock tracked, one package-lock.json: clean, and the control still runs
#   allow_control    a hit whose id is in the allowlist with a future "until"
#   fault    a high advisory in the tracked bun.lock
#   fault2   a blind scanner: the planted control comes back clean (must be cannot audit)
#   fault3   the scanner finds no packages in the lock (exit 128)
#   fault4   the scanner crashes on every attempt (exit 127)
#   fault5   a report with zero packages and exit 0
#   fault6   no scanner installed
#   fault7   a binary bun.lockb is tracked
#   fault8   no lockfile of any kind is tracked
#   fault9   an advisory with no severity and no score, at --level critical (never dropped)
#   fault10  a hit whose allowlist entry has expired
#   fault11  the installer is handed a download whose checksum is wrong (nothing is installed)
#   fault12  the scanner exits 1 but its report lists no vulnerability
#   (r2, Codex MUST 1) zero real bun.lock with package-lock.json files tracked is clean ONLY when the
#   planted control was scanned (packages > 0) and came back red in the SAME run:
#   proof_control  that clean run printed the control's package count (> 0) and its advisories
#   fault16  the same tree run WITHOUT --prove-red: nothing was scanned, so it is cannot audit
#   fault17  the same tree with a blind scanner: the control came back clean, cannot audit
#   (r2, Codex MUST 2) a tracked lockfile in an excluded directory is never silently dropped:
#   fault18  app/bun.lock is scanned, app/node_modules/dep/bun.lock is tracked beside it
#   fault19  only a package-lock.json is tracked, plus a node_modules/x/bun.lock
#   (r3) unicode_control  a bun.lock under an accented directory (café/) is scanned, not misread
#        because git quotes non-ASCII paths: the run is clean and examines the lock
# The scheduled wrapper (.github/scripts/osv-bun-scheduled.sh), with a stub gh behind ORK_GH:
#   sched_control    a clean scan: exit 0 and gh is never called
#   fault13  a hit: the step is red and ONE advisory issue is created
#   fault14  a scan that cannot complete: the step is red and the cannot-audit issue is created
#   fault15  the wrapper is handed an argument (it must refuse, never narrow)
set -uo pipefail
H="${H:?set by the fault-arms runner}"
REPO="${REPO:?set by the fault-arms runner}"
G="$REPO/.github/scripts/osv-bun-locks.sh"
F="$H/fixtures/osv-bun-locks"; rm -rf "$F"; mkdir -p "$F"
# Fixture repos are committed to below: read only a throwaway git config (#4664).
# shellcheck disable=SC1091
source "$REPO/tests/fixtures/git-isolate.sh"
git_isolate "$F"

cat > "$F/stub-osv" <<'STUB'
#!/usr/bin/env bash
# Canned osv-scanner. Reads --lockfile bun.lock:PATH and --output-file FILE; ignores the rest.
lock=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --lockfile) lock="${2#bun.lock:}"; shift 2 ;;
    --output-file) out="$2"; shift 2 ;;
    *) shift ;;
  esac
done
vuln() { # vuln ID SEVERITY_JSON SCORE_JSON
  printf '{"results":[{"source":{"path":"%s","type":"lockfile"},"packages":[{"package":{"name":"lodash","version":"4.17.20","ecosystem":"npm"},"vulnerabilities":[{"id":"%s","aliases":["CVE-0000-0001"],"summary":"canned","database_specific":%s}],"groups":[{"ids":["%s"],"max_severity":%s}]}]}]}\n' "$lock" "$1" "$2" "$1" "$3" > "$out"
}
clean() { printf '{"results":[{"source":{"path":"%s","type":"lockfile"},"packages":[{"package":{"name":"left-pad","version":"1.3.0","ecosystem":"npm"}}]}]}\n' "$lock" > "$out"; }
case "$lock" in
  */planted-fixture/bun.lock)
    if [ "${STUB_MODE:-clean}" = blind ]; then clean; exit 0; fi
    vuln GHSA-plan-ted0-0000 '{"severity":"HIGH"}' '"7.2"'; exit 1 ;;
esac
case "${STUB_MODE:-clean}" in
  clean|blind) clean; exit 0 ;;
  hit) vuln GHSA-test-0000-0001 '{"severity":"HIGH"}' '"8.1"'; exit 1 ;;
  unranked) vuln GHSA-test-0000-0002 '{}' '""'; exit 1 ;;
  empty) echo "No package sources found" >&2; exit 128 ;;
  crash) echo "stub: could not reach the database" >&2; exit 127 ;;
  nopkgs) printf '{"results":[{"source":{"path":"%s","type":"lockfile"},"packages":[]}]}\n' "$lock" > "$out"; exit 0 ;;
  cutshort) clean; exit 1 ;;
esac
exit 99
STUB
chmod 755 "$F/stub-osv"

commit() { git -C "$1" add -A > /dev/null && git -C "$1" -c user.name=fault-arm -c user.email=fault-arm@example.invalid commit -q -m planted; }

# make_repo ARM KIND: KIND is bun (app/bun.lock), npm (package-lock.json only), lockb, or none.
make_repo() {
  local d="$F/$1"; mkdir -p "$d/app"
  printf '{"name":"app","version":"1.0.0"}\n' > "$d/app/package.json"
  case "$2" in
    bun) cp "$REPO/tests/security/fixtures/bun-osv-planted/bun.lock.fixture" "$d/app/bun.lock" ;;
    npm) printf '{"name":"app","lockfileVersion":3,"packages":{}}\n' > "$d/app/package-lock.json" ;;
    lockb) cp "$REPO/tests/security/fixtures/bun-osv-planted/bun.lock.fixture" "$d/app/bun.lock"; printf 'binary' > "$d/app/bun.lockb" ;;
    none) ;;
  esac
  git init -q "$d"; commit "$d"
}

# run ARM MODE [extra args]: the real script on the fixture repo, with the stub scanner.
run() {
  local arm="$1" mode="$2"; shift 2
  STUB_MODE="$mode" ORK_OSV_SCANNER="$F/stub-osv" ORK_OSV_RETRY_SLEEP=0 \
    bash "$G" --root "$F/$arm" --allowlist "$F/$arm.allow.json" --prove-red "$@" > "$F/out.$arm.txt" 2>&1
  echo $?
}

make_repo control bun;         control_rc=$(run control clean)
make_repo nolock_control npm;  nolock_control_rc=$(run nolock_control clean)
make_repo allow_control bun
printf '{"_schema":{},"GHSA-test-0000-0001":{"reason":"fault arm","until":"2999-01-01"}}\n' > "$F/allow_control.allow.json"
allow_control_rc=$(run allow_control hit)

make_repo fault bun;    fault_rc=$(run fault hit)
make_repo fault2 bun;   fault2_rc=$(run fault2 blind)
make_repo fault3 bun;   fault3_rc=$(run fault3 empty)
make_repo fault4 bun;   fault4_rc=$(run fault4 crash)
make_repo fault5 bun;   fault5_rc=$(run fault5 nopkgs)
make_repo fault6 bun
ORK_OSV_SCANNER="$F/no-such-scanner" bash "$G" --root "$F/fault6" --prove-red > "$F/out.fault6.txt" 2>&1; fault6_rc=$?
make_repo fault7 lockb; fault7_rc=$(run fault7 clean)
make_repo fault8 none;  fault8_rc=$(run fault8 clean)
make_repo fault9 bun;   fault9_rc=$(run fault9 unranked --level critical)
make_repo fault10 bun
printf '{"GHSA-test-0000-0001":{"reason":"fault arm","until":"2020-01-01"}}\n' > "$F/fault10.allow.json"
fault10_rc=$(run fault10 hit)
make_repo fault12 bun;  fault12_rc=$(run fault12 cutshort)

# run_noproof ARM MODE: the same, but WITHOUT --prove-red (nothing proves the scanner can see a red).
run_noproof() {
  local arm="$1" mode="$2"; shift 2
  STUB_MODE="$mode" ORK_OSV_SCANNER="$F/stub-osv" ORK_OSV_RETRY_SLEEP=0 \
    bash "$G" --root "$F/$arm" --allowlist "$F/$arm.allow.json" "$@" > "$F/out.$arm.txt" 2>&1
  echo $?
}

# MUST 1: zero real bun.lock, package-lock.json tracked.
proof_control=0
grep -E -q 'fixture: scanned lodash 4\.17\.20 \([1-9][0-9]* package\(s\)\), advisories: GHSA' "$F/out.nolock_control.txt" || proof_control=1
make_repo fault16 npm;  fault16_rc=$(run_noproof fault16 clean)
make_repo fault17 npm;  fault17_rc=$(run fault17 blind)

# r3: a bun.lock under an accented directory.
d="$F/unicode_control"; mkdir -p "$d/café"
printf '{"name":"cafe","version":"1.0.0"}\n' > "$d/café/package.json"
cp "$REPO/tests/security/fixtures/bun-osv-planted/bun.lock.fixture" "$d/café/bun.lock"
git init -q "$d"; commit "$d"
unicode_control_rc=$(run unicode_control clean)
unicode_examined=0
grep -q 'examined 1 package(s) in 1 bun.lock file(s)' "$F/out.unicode_control.txt" || unicode_examined=1

# MUST 2: a tracked lockfile in an excluded directory.
make_repo fault18 bun
mkdir -p "$F/fault18/app/node_modules/dep"
cp "$F/fault18/app/bun.lock" "$F/fault18/app/node_modules/dep/bun.lock"
commit "$F/fault18"
fault18_rc=$(run fault18 clean)
make_repo fault19 npm
mkdir -p "$F/fault19/node_modules/x"
cp "$REPO/tests/security/fixtures/bun-osv-planted/bun.lock.fixture" "$F/fault19/node_modules/x/bun.lock"
commit "$F/fault19"
fault19_rc=$(run fault19 clean)

# The scheduled wrapper. A shim stands in for the scan script so the wrapper's own call (no
# arguments beyond --prove-red and --summary-out) reaches the real scan on a fixture repo.
cat > "$F/stub-gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$GH_LOG"
if [ "$1 $2" = "issue list" ]; then echo '[]'; fi
exit 0
STUB
chmod 755 "$F/stub-gh"
cat > "$F/scan-shim" <<SHIM
#!/usr/bin/env bash
exec bash "$G" --root "\$SHIM_ROOT" "\$@"
SHIM
# sched ARM MODE [wrapper args]: prints the wrapper's exit status; the gh calls land in $F/gh.ARM.log.
sched() {
  local arm="$1" mode="$2"; shift 2
  mkdir -p "$F/rt.$arm"; : > "$F/gh.$arm.log"
  SHIM_ROOT="$F/$arm" STUB_MODE="$mode" ORK_OSV_SCANNER="$F/stub-osv" ORK_OSV_RETRY_SLEEP=0 \
    ORK_OSV_SCAN="$F/scan-shim" ORK_GH="$F/stub-gh" GH_LOG="$F/gh.$arm.log" \
    GITHUB_REPOSITORY=fault/arm RUNNER_TEMP="$F/rt.$arm" AUDIT_RUN_URL='' \
    bash "$REPO/.github/scripts/osv-bun-scheduled.sh" "$@" > "$F/out.$arm.txt" 2>&1
  echo $?
}
make_repo sched_control bun
sched_control_rc=$(sched sched_control clean)
[ -s "$F/gh.sched_control.log" ] && sched_control_rc=97   # a clean run must not touch gh

make_repo fault13 bun
fault13_rc=$(sched fault13 hit)
issue_control=0
[ "$(grep -c '^issue create .*npm audit: 1 advisories' "$F/gh.fault13.log")" = 1 ] || issue_control=1

make_repo fault14 bun
fault14_rc=$(sched fault14 crash)
cannot_control=0
[ "$(grep -c '^issue create .*\[cannot-audit\]' "$F/gh.fault14.log")" = 1 ] || cannot_control=1
grep -q 'advisories at' "$F/gh.fault14.log" && cannot_control=1   # never claims a hit

make_repo fault15 bun
fault15_rc=$(sched fault15 clean --dir "$F/fault15/app")

# fault11: the installer must refuse a download that does not match the pinned checksum.
printf 'not the scanner\n' > "$F/garbage.bin"
mkdir -p "$F/install-dest"
ORK_OSV_DOWNLOAD_URL="file://$F/garbage.bin" GITHUB_PATH='' \
  bash "$REPO/.github/scripts/install-osv-scanner.sh" "$F/install-dest" > "$F/out.fault11.txt" 2>&1; fault11_rc=$?
installed_control=0
[ -e "$F/install-dest/osv-scanner" ] && installed_control=1

for a in control nolock_control allow_control unicode_control fault16 fault17 fault18 fault19 fault fault2 fault3 fault4 fault5 fault6 fault7 fault8 fault9 fault10 fault11 fault12 sched_control fault13 fault14 fault15; do
  echo "--- $a:"; grep -E '✗|RESULT|install-osv-scanner|::error|osv-bun-scheduled' "$F/out.$a.txt" | head -3
done >&2

printf 'RESULT gate=%s control=%s nolock_control=%s allow_control=%s installed_control=%s sched_control=%s issue_control=%s cannot_control=%s proof_control=%s unicode_control=%s unicode_examined_control=%s fault=%s fault2=%s fault3=%s fault4=%s fault5=%s fault6=%s fault7=%s fault8=%s fault9=%s fault10=%s fault11=%s fault12=%s fault13=%s fault14=%s fault15=%s fault16=%s fault17=%s fault18=%s fault19=%s\n' \
  osv-bun-locks "$control_rc" "$nolock_control_rc" "$allow_control_rc" "$installed_control" "$sched_control_rc" "$issue_control" "$cannot_control" "$proof_control" "$unicode_control_rc" "$unicode_examined" \
  "$fault_rc" "$fault2_rc" "$fault3_rc" "$fault4_rc" "$fault5_rc" "$fault6_rc" "$fault7_rc" "$fault8_rc" \
  "$fault9_rc" "$fault10_rc" "$fault11_rc" "$fault12_rc" "$fault13_rc" "$fault14_rc" "$fault15_rc" \
  "$fault16_rc" "$fault17_rc" "$fault18_rc" "$fault19_rc"
