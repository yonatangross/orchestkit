#!/usr/bin/env bash
# Dependency audit gate — blocks on moderate+ CVEs across every tracked
# package-lock.json and bun.lock tree. Part of the security-tests suite
# because a CVE in a dev dependency is still shipping code we would not want
# to ignore.
#
# Scope: every tracked package-lock.json, read from git (none since the root
# moved to bun.lock), goes through npm audit. Every tracked bun.lock is
# scanned by .github/scripts/osv-bun-locks.sh,
# which this file also runs, so the local suite and the pre-push hook read the
# same locks CI does. check-lockfile-coverage.sh fails if a tracked lock is
# read by no gate.
#
# Severity threshold: moderate (default). Override with NPM_AUDIT_LEVEL=low
# for stricter runs, or high to relax.
#
# Allowlist: .claude/audit-allowlist.json holds advisory IDs we have
# consciously accepted. Format:
#   { "<advisory-id>": { "reason": "...", "until": "YYYY-MM-DD" } }
# An expired "until" date fails the test even for allowlisted IDs, so
# exceptions are forced to be revisited.
#
# Part of Road to 10 — Wave 3 (Lever 3: Security).

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
LEVEL="${NPM_AUDIT_LEVEL:-moderate}"
ALLOWLIST="$PROJECT_ROOT/.claude/audit-allowlist.json"
AUDIT_WRAPPER="${ORK_AUDIT_WRAPPER:-$PROJECT_ROOT/.github/scripts/npm-audit-with-retry.sh}"
CHANGE_GATE="$PROJECT_ROOT/.github/scripts/audit-gate.sh"

# expect_classification lives here. Sourcing it puts this file on the mutation protocol
# tests/security/mutation-gate.sh reads, so the gate can prove the canary below can fail. The helper
# turns on `set -e` and sets its own SCRIPT_DIR; this file never relied on either, so -e goes back
# off (the walk below reads exit statuses on purpose).
# shellcheck source=../fixtures/test-helpers.sh
source "$PROJECT_ROOT/tests/fixtures/test-helpers.sh"
set +e

RED=$'\033[0;31m'
GREEN=$'\033[0;32m'
YELLOW=$'\033[1;33m'
NC=$'\033[0m'

PASS=0
FAIL=0

pass() { echo "  ${GREEN}✓${NC} $1"; PASS=$((PASS + 1)); }
fail() { echo "  ${RED}✗${NC} $1"; FAIL=$((FAIL + 1)); }
warn() { echo "  ${YELLOW}⚠${NC} $1"; }

echo "════════════════════════════════════════════════════════════════"
echo "  npm audit gate (severity ≥ ${LEVEL})"
echo "════════════════════════════════════════════════════════════════"
echo ""

# Build allowlist lookup (advisory-id → status) with date-aware expiry
ACTIVE_IDS=()
if [[ -f "$ALLOWLIST" ]]; then
  TODAY=$(date -u +%Y-%m-%d)
  # jq: emit ids whose "until" date is in the future OR missing
  while read -r id; do
    [[ -n "$id" ]] && ACTIVE_IDS+=("$id")
  done < <(jq -r --arg today "$TODAY" '
    to_entries[] | select(.value.until == null or .value.until > $today) | .key
  ' "$ALLOWLIST" 2>/dev/null)

  # Warn on expired entries (so they get revisited)
  while read -r id; do
    [[ -n "$id" ]] && warn "audit allowlist entry $id has expired — remove or extend"
  done < <(jq -r --arg today "$TODAY" '
    to_entries[] | select(.value.until != null and .value.until <= $today) | .key
  ' "$ALLOWLIST" 2>/dev/null)
fi

is_allowlisted() {
  local target="$1"
  # An empty allowlist is the goal state, not an edge case, so say so before
  # expanding the array: under `set -u` a bare "${ACTIVE_IDS[@]}" on an empty
  # array is an unbound-variable error in bash < 4.4, which would abort the
  # gate on the exact day the last exception is retired.
  [[ "${#ACTIVE_IDS[@]}" -eq 0 ]] && return 1
  # `local` is load-bearing. Bash uses dynamic scoping, so an unscoped loop
  # variable named `id` here reassigns the CALLER's `id` (audit_project declares
  # one). Without it, every failure message printed the last allowlist key
  # instead of the offending advisory, pointing readers at the wrong ID.
  local id
  for id in "${ACTIVE_IDS[@]}"; do
    [[ "$id" == "$target" ]] && return 0
  done
  return 1
}

AUDITED_DIRS=()

audit_project() {
  local label="$1"
  local dir="$2"
  AUDITED_DIRS+=("$dir")

  if [[ ! -f "$dir/package.json" ]]; then
    warn "$label: no package.json, skipping"
    return 0
  fi
  # No node_modules requirement. This gate used to skip (and therefore silently
  # PASS) any tree that was not installed, and the CI setup action installs only
  # the root and the hook tree, so docs/site and src/mcp-server were never audited
  # and their advisories, including 5 high-severity sharp/libvips ones, never
  # surfaced. Auditing --package-lock-only fixes that at the root: it reads the
  # lockfile rather than an install, so every tree is audited on every run.
  #
  # It also sidesteps an auth problem that an install-based fix cannot. docs/site
  # depends on @yonatan-hq/analytics from GitHub Packages, and NPM_TOKEN is
  # deliberately withheld on pull_request runs (#2536, see docs.yml) so that PR
  # author code never executes with the token in env. An `npm ci` here would 401
  # on every PR; reading the lockfile needs no registry auth at all.
  #
  # Auditing the lockfile is also the more correct question for a gate: it
  # describes what CI and production will install, not what happens to be
  # sitting in a contributor's node_modules.
  #
  # KNOWN LIMIT: npm resolves advisories by POSTing the whole tree to
  # registry.npmjs.org's bulk endpoint. Dependencies hosted elsewhere -- notably
  # @yonatan-hq/* on GitHub Packages in docs/site -- are therefore never checked,
  # with or without --package-lock-only. "All four trees are audited" means all
  # four are WALKED; it does not mean every dependency in them has advisory
  # coverage. Private-registry packages need their own scanning.
  if [[ ! -f "$dir/package-lock.json" ]]; then
    fail "$label: no package-lock.json — cannot audit this tree"
    echo ""
    return 1
  fi

  echo "▶ $label ($dir)"

  local report errfile
  errfile=$(mktemp "${TMPDIR:-/tmp}/ork.XXXXXX") || return 2
  # npm audit exits 1 whenever findings exist, which is the normal case here, so
  # its exit code cannot distinguish "found CVEs" from "could not run". We decide
  # on the report instead. stderr is captured rather than discarded: an earlier
  # version sent it to /dev/null, which is precisely how a registry 401 would
  # have been reported as the uninformative "produced no output".
  report=$(bash "$AUDIT_WRAPPER" "$dir" "--audit-level=$LEVEL" --package-lock-only --json 2>"$errfile")

  if [[ -z "$report" ]] || ! jq -e . >/dev/null 2>&1 <<<"$report"; then
    fail "$label: npm audit produced no usable JSON report"
    sed 's/^/      /' "$errfile" | head -5
    rm -f "$errfile"
    echo ""
    return 1
  fi
  rm -f "$errfile"

  local total
  total=$(echo "$report" | jq -r '.metadata.vulnerabilities | to_entries | map(select(.key == "moderate" or .key == "high" or .key == "critical")) | map(.value) | add // 0' 2>/dev/null || echo "0")

  # npm's counts cover only the five severity words it knows, and only moderate and up are summed
  # above. An advisory whose severity is missing, not a string, or a word npm does not use is in
  # none of those counts, so a count of 0 must never end the audit on its own: the advisories are
  # read too, and each one with a severity outside the known set is a failure (never counted as
  # zero, never skipped). A jq failure here is a failure of the audit, not a pass.
  local unknown
  if ! unknown=$(echo "$report" | jq -r '[.vulnerabilities // {} | to_entries[] | .value.via[]? | select(type == "object") | (.severity | if type == "string" then . else "" end) as $s | select((["info", "low", "moderate", "high", "critical"] | index($s)) == null)] | length'); then
    fail "$label: cannot read the advisory severities from the npm audit report"
    echo ""
    return 1
  fi

  if [[ "$total" -eq 0 && "$unknown" -eq 0 ]]; then
    pass "$label: 0 findings ≥ $LEVEL"
    echo ""
    return 0
  fi

  # Walk each advisory. Fail only on those not in the allowlist.
  local unlisted=0
  while read -r advisory; do
    [[ -z "$advisory" ]] && continue
    local id sev title
    id=$(echo "$advisory" | jq -r '.id // .source // "unknown"')
    sev=$(echo "$advisory" | jq -r '.severity // "?"')
    case "$sev" in
      info|low|moderate|high|critical) ;;
      *) sev="unknown severity" ;;
    esac
    title=$(echo "$advisory" | jq -r '.title // "(no title)"')
    if is_allowlisted "$id"; then
      warn "$label: $id [$sev] $title — allowlisted"
    else
      fail "$label: $id [$sev] $title — NOT in allowlist"
      unlisted=$((unlisted + 1))
    fi
  done < <(echo "$report" | jq -c '.vulnerabilities // {} | to_entries[] | .value.via[]? | select(type=="object")' 2>/dev/null)

  if [[ "$unlisted" -eq 0 ]]; then
    pass "$label: $total finding(s), all allowlisted"
  fi
  echo ""
  [[ "$unlisted" -eq 0 ]]
}

# ─── canary: can this audit still see a known advisory? ─────────────────────
# A gate that reports 0 findings is only evidence if it could have reported one. This runs the real
# audit_project against a stubbed advisory source (the ORK_AUDIT_WRAPPER seam's shape, a script that
# prints a canned npm report) and an empty allowlist, and expects the audit to FAIL. It is the file's
# first assertion, so the mutation gate inverts it and must see it detected, and it runs in every mode
# (before the change-mode dispatch below). Exit 1 from audit_project is the decision (yes), exit 0 is no,
# anything else is ERROR, which is never a pass.
canary_audit_fails_on_known_advisory() {
  local dir rc=0
  dir="$(mktemp -d "${TMPDIR:-/tmp}/ork-audit-canary.XXXXXX")" || return 2
  printf '{}\n' > "$dir/package.json"
  printf '{}\n' > "$dir/package-lock.json"
  jq -n '{vulnerabilities: {"canary-pkg": {name: "canary-pkg", severity: "moderate",
            via: [{source: "canary-0", name: "canary-pkg", title: "canary advisory", severity: "moderate"}]}},
          metadata: {vulnerabilities: {info: 0, low: 0, moderate: 1, high: 0, critical: 0, total: 1}}}' > "$dir/report.json"
  printf '#!/usr/bin/env bash\ncat "%s/report.json"\nexit 1\n' "$dir" > "$dir/stub.sh"
  # A subshell: the canary must not move this run's counters, its audited-directory list, or its wrapper.
  ( AUDIT_WRAPPER="$dir/stub.sh"; ACTIVE_IDS=(); audit_project "canary" "$dir" ) > "$dir/out.txt" 2>&1 || rc=$?
  rm -rf "$dir"
  case "$rc" in
    1) return 0 ;;
    0) return 1 ;;
    *) return 2 ;;
  esac
}
expect_classification yes canary_audit_fails_on_known_advisory "canary: the audit fails on a known moderate advisory"

# ─── bun.lock trees: the same OSV scan the Dependency Audit job runs ────────
# Runs in every mode, before the npm dispatch, over every tracked bun.lock: npm
# audit reads package-lock.json only, so without this a tree that moved to
# bun.lock would pass the local suite and the pre-push hook unread. With no
# scanner on the machine the pinned, checksum-checked release is fetched into a
# fresh private directory every run; if that fails the audit fails (cannot audit
# is never a pass).
bun_lock_scan() {
  local scanner="${ORK_OSV_SCANNER:-}" dest="" level="$LEVEL" rc=0
  # The tracked bun.lock files come from git. With no git metadata (a tarball, a
  # copied tree) they cannot be listed, and "cannot list" is not "no locks".
  local locks
  if ! git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree > /dev/null 2>&1; then
    echo "  bun.lock trees: cannot list the tracked bun.lock files (no git metadata at $PROJECT_ROOT), failing closed" >&2
    return 2
  fi
  locks="$(git -C "$PROJECT_ROOT" ls-files '*bun.lock')" || return 2
  if [[ -z "$locks" ]]; then
    # Nothing to scan is fine only while npm trees exist for the walk below. No
    # lockfile of either kind means this whole audit would examine nothing.
    [[ -n "$(git -C "$PROJECT_ROOT" ls-files '*package-lock.json')" ]] && return 0
    echo "  no bun.lock and no package-lock.json is tracked under $PROJECT_ROOT, nothing to audit: failing closed" >&2
    return 2
  fi
  if [[ -z "$scanner" ]]; then
    scanner="$(command -v osv-scanner || true)"
  fi
  if [[ -z "$scanner" ]]; then
    # Never reuse a binary from a fixed path: under a shared /tmp anyone could
    # have put it there. A new 0700 directory, a verified download, removed after.
    dest="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/osv-scanner-bin.XXXXXX")" || return 2
    chmod 700 "$dest" || { rm -rf "$dest"; return 2; }
    # This directory is deleted after the scan. Keep it off later Actions steps' PATH.
    if ! GITHUB_PATH='' bash "$PROJECT_ROOT/.github/scripts/install-osv-scanner.sh" "$dest"; then
      rm -rf "$dest"
      return 2
    fi
    scanner="$dest/osv-scanner"
  fi
  [[ "$level" == "info" ]] && level="low"
  ORK_OSV_SCANNER="$scanner" bash "$PROJECT_ROOT/.github/scripts/osv-bun-locks.sh" \
    --level "$level" --allowlist "$ALLOWLIST" --prove-red || rc=$?
  [[ -z "$dest" ]] || rm -rf "$dest"
  return "$rc"
}
BUN_RC=0
bun_lock_scan || BUN_RC=$?

# ─── which rule: the whole tree, or the change (orchestkit row 10, part 2) ──
# The mode is decided in ONE place, .github/scripts/audit-gate.sh, from the event: a pull_request
# run (and the pre-push hook, which asks for it) judges the CHANGE through that script, which is
# the same script the "Dependency Audit" row calls, so the rule cannot drift. Every other run
# (push to main, a manual run with no event) falls through to the whole-tree walk below, unchanged.
# A gate that cannot be read or cannot say its mode is a failure, never a skip.
if ! AUDIT_MODE="$(bash "$CHANGE_GATE" --print-mode)"; then
  echo "  npm audit gate: cannot decide the audit mode (is $CHANGE_GATE readable?), failing closed" >&2
  exit 2
fi
if [[ "$AUDIT_MODE" == "change" ]]; then
  # Not `exec`: that replaced this process, so a canary that had already failed (FAIL, or the
  # sourced helper's TESTS_FAILED) was thrown away and the file exited on the gate's status alone.
  # Under the mutation gate, which runs this file on pull_request with the canary inverted, that
  # read as SWALLOWED. The gate's own status passes through unless the canary failed.
  change_gate_rc=0
  bash "$CHANGE_GATE" || change_gate_rc=$?
  if [[ "$FAIL" -gt 0 || "${TESTS_FAILED:-0}" -gt 0 ]]; then
    echo "  npm audit gate: the canary failed, so this run cannot vouch for the change audit above" >&2
    exit 1
  fi
  if [[ "$BUN_RC" -ne 0 ]]; then
    echo "  npm audit gate: the bun.lock scan failed (exit $BUN_RC), see above" >&2
    exit "$BUN_RC"
  fi
  exit "$change_gate_rc"
fi

AUDIT_LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ork-audit-projects.XXXXXX")" || exit 1
trap 'rm -rf "$AUDIT_LOG_DIR"; cleanup_test_env' EXIT
AUDIT_PIDS=()
AUDIT_LOGS=()

start_audit() {
  local label="$1"
  local dir="$2"
  local logfile

  AUDITED_DIRS+=("$dir")
  logfile="$(mktemp "$AUDIT_LOG_DIR/audit.XXXXXX")" || exit 1
  (audit_project "$label" "$dir") >"$logfile" 2>&1 &
  AUDIT_PIDS+=("$!")
  AUDIT_LOGS+=("$logfile")
}

# ─── run across EVERY tracked package-lock.json ─────────────────────
# Read from git, not from a list kept here. The hand-kept list walked four of six
# trees until 2026-08-04, and the two it skipped carried advisories nobody saw: a
# tree missing from such a list is not "unaudited", it silently PASSES. The root
# was the last npm tree to move to bun.lock (Bun move, step 4), so the walk is
# empty today and the OSV scan above reads every tree; a package-lock.json that
# comes back is audited the day it is tracked. No lockfile of either kind, or a
# git that cannot list them, already failed in bun_lock_scan.
while IFS= read -r lock; do
  case "$lock" in ''|*node_modules*) continue ;; esac
  reldir="$(dirname "$lock")"
  if [[ "$reldir" == "." ]]; then
    start_audit "root" "$PROJECT_ROOT"
  else
    start_audit "$reldir" "$PROJECT_ROOT/$reldir"
  fi
done < <(git -c core.quotePath=false -C "$PROJECT_ROOT" ls-files '*package-lock.json')

if [[ "$BUN_RC" -eq 0 ]]; then
  pass "bun.lock trees: OSV scan clean"
else
  fail "bun.lock trees: OSV scan failed (exit $BUN_RC), see above"
fi

for index in "${!AUDIT_PIDS[@]}"; do
  status=0
  wait "${AUDIT_PIDS[$index]}" || status=$?
  cat "${AUDIT_LOGS[$index]}"
  if [[ "$status" -eq 0 ]]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
  fi
done

# ─── summary ───────────────────────────────────────────────────────
echo "════════════════════════════════════════════════════════════════"
echo "  Total: $((PASS + FAIL))  |  Passed: ${GREEN}${PASS}${NC}  |  Failed: ${RED}${FAIL}${NC}"
echo "════════════════════════════════════════════════════════════════"

[[ $FAIL -eq 0 && "${TESTS_FAILED:-0}" -eq 0 ]] || exit 1
exit 0
