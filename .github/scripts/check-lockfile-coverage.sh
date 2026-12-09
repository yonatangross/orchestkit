#!/usr/bin/env bash
# Lockfile coverage guard (Bun move, step 2).
#
# The rule it holds: no dependency tree may sit outside the vulnerability gate and the update bot.
# package-lock.json trees are held by the npm audit gate (tests/security/test-npm-audit-coverage.sh
# guards that side). This guard holds the bun.lock side, and the handover between the two:
#
#   wiring (checked on every run, with or without a bun.lock in the tree, so it cannot rot unseen)
#     1. .github/scripts/osv-bun-locks.sh exists
#     2. the "Dependency Audit" job of ci.yml runs it on the whole tree: no --dir, no --level, and
#        none of its three new steps (this guard, the installer, the scan) has an `if:` or a
#        `continue-on-error:`
#     3. the scheduled audit workflow runs it on the whole tree as well, through
#        .github/scripts/osv-bun-scheduled.sh, with no arguments on the workflow's call, and its
#        installer and scan steps keep `if: always()` (an earlier npm step failing must not skip them)
#     4. scripts/ci/heavy-scope.sh owes the Dependency Audit job to a pull request that changes
#        only a bun.lock, renovate.json or one of the scan's own files
#     5. renovate.json is JSON, keeps the bun manager on, sets constraints.bun, keeps
#        osvVulnerabilityAlerts and vulnerabilityAlerts on, extends no repository-hosted preset
#        (github>..., gitlab>..., local>...: this repository is public under a personal account and
#        cannot read the org's private preset, and a preset that does not resolve stops the whole
#        Renovate run), and sets its own ignorePaths (so the list this guard matches bun.lock paths
#        against is the list Renovate uses, not one a preset brings), and its description does not
#        claim fix pull requests Renovate cannot open (a transitive or range-declared dependency)
#        and names the OSV scan as what covers them
#   every tracked lockfile
#     6. a kind no gate reads (bun.lockb, pnpm-lock.yaml, yarn.lock, npm-shrinkwrap.json) fails, and
#        so does a lockfile at a path its own gate skips: any lock under a node_modules directory, and
#        any package-lock.json whose path contains "node_modules" (the npm audit scripts skip those)
#     7. every tracked bun.lock is in the list osv-bun-locks.sh says it scans (--list), has a
#        tracked package.json beside it, and is not under a path Renovate ignores
#     8. at least one lockfile is tracked (an empty tree is not "covered")
#   the handover (only with a base ref)
#     9. a package-lock.json that the base has and this tree does not must be replaced by a
#        tracked bun.lock in the same directory, or its package.json must be gone too. A package.json
#        that git sees as MOVED (a rename) is not gone: its destination directory must hold a
#        scanned bun.lock or an audited package-lock.json (a package.json renamed to another file
#        name is a retired package, not a move). Below git's 50 percent similarity a rewritten
#        manifest reads as delete plus add and passes as a deletion: a known limit.
#   paths: git is read with core.quotePath=false so accented directories match; a lock or manifest
#   path git still quotes (a double quote, a backslash, a control character) is CANNOT CHECK
#
# Offline and read-only: it reads tracked files and runs two repo scripts in their list modes.
#
# Usage: .github/scripts/check-lockfile-coverage.sh [--root DIR] [--base REF]
# Base ref: --base, else ORK_COVERAGE_BASE. Without one, check 9 is not run and the output says so.
# Exit status: 0 covered, 1 at least one gap, 2 could not check (not a git tree, no jq, a base ref
# that does not resolve). Never a pass.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BASE="${ORK_COVERAGE_BASE:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --root) ROOT="${2:?--root needs a directory}"; shift 2 ;;
    --base) BASE="${2:?--base needs a ref}"; shift 2 ;;
    -h|--help) sed -n '2,32p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "check-lockfile-coverage: unknown argument: $1" >&2; exit 2 ;;
  esac
done

# Every git call below reads paths RAW (core.quotePath=false): by default git writes a path with a
# non-ASCII byte as "caf\303\251/..." with quotes, and the name matches below would silently miss it.
# What git still quotes with that setting (a double quote, a backslash, a control character in the
# path) cannot be matched either, so a lock or manifest path like that is CANNOT CHECK, never a pass.
git_raw() { git -c core.quotePath=false "$@"; }
reject_quoted_paths() { # reject_quoted_paths FILE LABEL
  if grep -E $'(^|\t)"' "$1" | grep -q -E '(bun\.lockb?|package-lock\.json|package\.json|pnpm-lock\.yaml|yarn\.lock|npm-shrinkwrap\.json)"'; then
    cannot "$2 holds a lockfile or manifest path with a double quote, a backslash or a control character, which git quotes and this guard cannot match"
  fi
}

cannot() {
  echo "  ✗ cannot check: $1"
  echo "  RESULT: CANNOT CHECK (exit 2). Nothing here is a pass."
  exit 2
}

PASS=0
FAIL=0
pass() { echo "  ✓ $1"; PASS=$((PASS + 1)); }
fail() { echo "  ✗ $1"; FAIL=$((FAIL + 1)); }

# step_block FILE NAME: the YAML step "      - name: NAME" (six-space list item) up to the next step.
step_block() {
  awk -v n="      - name: $2" '
    /^      - / { if (on) exit; on = ($0 == n) }
    on { print }' "$1"
}

echo "════════════════════════════════════════════════════════════════"
echo "  lockfile coverage guard: $ROOT"
echo "════════════════════════════════════════════════════════════════"

command -v jq > /dev/null 2>&1 || cannot "jq is not installed"
git -C "$ROOT" rev-parse --is-inside-work-tree > /dev/null 2>&1 || cannot "$ROOT is not a git work tree"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ork-lock-coverage.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

SCAN="$ROOT/.github/scripts/osv-bun-locks.sh"
CI_YML="$ROOT/.github/workflows/ci.yml"
SCHEDULED="$ROOT/.github/workflows/npm-audit-scheduled.yml"
SCOPE="$ROOT/scripts/ci/heavy-scope.sh"
RENOVATE="$ROOT/renovate.json"
SCAN_CALL='bash .github/scripts/osv-bun-locks.sh'

# ─── 1. the scan script ────────────────────────────────────────────────────
if [[ -f "$SCAN" ]]; then
  pass "the scan script exists (.github/scripts/osv-bun-locks.sh)"
else
  fail "the scan script .github/scripts/osv-bun-locks.sh is missing"
fi

# ─── 2. ci.yml, job security-audit ("Dependency Audit") ────────────────────
if [[ -f "$CI_YML" ]]; then
  # The job block, then the one step that holds the call.
  awk '/^  security-audit:[[:space:]]*$/ {on = 1; next} on && /^  [A-Za-z0-9_-]+:[[:space:]]*$/ {on = 0} on' "$CI_YML" > "$WORK/job.txt"
  awk -v needle="$SCAN_CALL" '
    /^      - / { if (hit) { printf "%s", block; found = 1 } block = ""; hit = 0 }
    { block = block $0 "\n"; if (index($0, needle) && $0 !~ /^[[:space:]]*#/) hit = 1 }
    END { if (hit) { printf "%s", block; found = 1 } exit(found ? 0 : 1) }' "$WORK/job.txt" > "$WORK/step.txt" || true
  if [[ ! -s "$WORK/job.txt" ]]; then
    fail "ci.yml has no security-audit job (the required check \"Dependency Audit\")"
  elif ! grep -q -E '^    name: Dependency Audit[[:space:]]*$' "$WORK/job.txt"; then
    fail "the security-audit job in ci.yml is no longer named \"Dependency Audit\" (a required check name)"
  elif [[ ! -s "$WORK/step.txt" ]]; then
    fail "the Dependency Audit job in ci.yml does not run $SCAN_CALL"
  elif grep -q -E '^        (if|continue-on-error):' "$WORK/step.txt"; then
    fail "the bun.lock scan step in the Dependency Audit job carries an if: or continue-on-error:, so it can be skipped or ignored"
  elif grep -F "$SCAN_CALL" "$WORK/step.txt" | grep -q -E -- '--dir|--level|--list|--allowlist|\|\|'; then
    fail "the bun.lock scan step in the Dependency Audit job narrows or softens the scan"
  elif ! grep -F "$SCAN_CALL" "$WORK/step.txt" | grep -q -- '--prove-red'; then
    fail "the bun.lock scan step in the Dependency Audit job dropped --prove-red, so a blind scanner would read clean"
  else
    pass "the Dependency Audit job in ci.yml runs the bun.lock scan on the whole tree, unconditionally, with the red control"
  fi
  # The guard and the installer are held to the same rule as the scan: a condition on either one
  # skips the check, or leaves the scan with no scanner (which fails closed, but only by accident).
  for step_name in "Lockfile coverage guard (bun.lock, Renovate, handover from package-lock.json)" \
                   "Install osv-scanner (pinned release, checksum verified)"; do
    block="$(step_block "$WORK/job.txt" "$step_name")"
    if [[ -z "$block" ]]; then
      fail "the Dependency Audit job in ci.yml has no step \"$step_name\""
    elif grep -q -E '^        (if|continue-on-error):' <<< "$block"; then
      fail "the step \"$step_name\" in the Dependency Audit job carries an if: or continue-on-error:, so it can be skipped or ignored"
    else
      pass "the step \"$step_name\" in the Dependency Audit job is unconditional"
    fi
  done
else
  fail ".github/workflows/ci.yml is missing"
fi

# ─── 3. the scheduled audit ────────────────────────────────────────────────
# The workflow calls the wrapper with no arguments (the wrapper refuses any), and the wrapper makes
# the one scan call: whole tree, with the red control.
WRAPPER="$ROOT/.github/scripts/osv-bun-scheduled.sh"
WRAPPER_CALL='bash .github/scripts/osv-bun-scheduled.sh'
# The greps below match the wrapper's own text; nothing in them is meant to expand.
# shellcheck disable=SC2016
if [[ ! -f "$SCHEDULED" ]]; then
  fail ".github/workflows/npm-audit-scheduled.yml is missing, so no scheduled run scans a bun.lock"
elif [[ ! -f "$WRAPPER" ]]; then
  fail ".github/scripts/osv-bun-scheduled.sh is missing, so the scheduled workflow has no bun.lock scan to run"
else
  sched_lines="$(grep -F "$WRAPPER_CALL" "$SCHEDULED" | grep -v -E '^[[:space:]]*#' || true)"
  wrap_lines="$(grep -E '^[[:space:]]*bash "\$SCAN" ' "$WRAPPER" || true)"
  if [[ -z "$sched_lines" ]]; then
    fail ".github/workflows/npm-audit-scheduled.yml does not run $WRAPPER_CALL"
  elif grep -v -q -E '^[[:space:]]*run: bash \.github/scripts/osv-bun-scheduled\.sh[[:space:]]*$' <<< "$sched_lines"; then
    fail ".github/workflows/npm-audit-scheduled.yml passes arguments to the bun.lock scan step or softens it (the call must be the whole run: line)"
  elif ! grep -q -F 'SCAN="${ORK_OSV_SCAN:-$SCRIPT_DIR/osv-bun-locks.sh}"' "$WRAPPER"; then
    fail ".github/scripts/osv-bun-scheduled.sh no longer runs osv-bun-locks.sh"
  elif [[ -z "$wrap_lines" ]] || grep -q -E -- '--dir|--level|--list|--allowlist' <<< "$wrap_lines"; then
    fail ".github/scripts/osv-bun-scheduled.sh does not make the scan call, or narrows it (--dir, --level, --list, --allowlist)"
  elif grep -v -q -- '--prove-red' <<< "$wrap_lines"; then
    fail ".github/scripts/osv-bun-scheduled.sh dropped --prove-red, so a blind scanner would read clean"
  else
    pass "the scheduled audit runs the bun.lock scan on the whole tree, with the red control"
  fi
  # The npm steps before these two can fail; without `if: always()` that failure skips the bun.lock
  # scan and the job still reads as one red npm step. The text of the run: line was never enough.
  for step_name in "Install osv-scanner (pinned release, checksum verified)" "OSV scan of every bun.lock"; do
    block="$(step_block "$SCHEDULED" "$step_name")"
    if [[ -z "$block" ]]; then
      fail "the scheduled audit workflow has no step \"$step_name\""
    elif grep -q -E '^        continue-on-error:' <<< "$block"; then
      fail "the scheduled step \"$step_name\" carries continue-on-error:, so a failure there is ignored"
    elif grep -q -E '^        if: always\(\)[[:space:]]*$' <<< "$block"; then
      pass "the scheduled step \"$step_name\" keeps if: always()"
    else
      fail "the scheduled step \"$step_name\" lost if: always(), so an earlier failing npm step would skip the bun.lock scan"
    fi
  done
fi

# ─── 4. heavy-scope owes the job to a bun.lock change ──────────────────────
if [[ -f "$SCOPE" ]]; then
  for changed in bun.lock mods/example/bun.lock renovate.json .github/scripts/osv-bun-locks.sh \
                 .github/scripts/install-osv-scanner.sh .github/scripts/check-lockfile-coverage.sh; do
    printf '%s\n' "$changed" > "$WORK/changed.txt"
    out="$(EVENT_NAME=pull_request HEAD_REF=feature/x HEAVY_SCOPE_FILES="$WORK/changed.txt" HEAVY_SCOPE_FILES_NUL='' bash "$SCOPE" 2> /dev/null || true)"
    if grep -q -x 'deps=true' <<< "$out"; then
      pass "heavy-scope owes Dependency Audit to a pull request that changes only $changed"
    else
      fail "heavy-scope does not owe Dependency Audit to a pull request that changes only $changed, so the scan would be skipped"
    fi
  done
else
  fail "scripts/ci/heavy-scope.sh is missing"
fi

# ─── 5. renovate.json ──────────────────────────────────────────────────────
RENOVATE_OK=0
if [[ ! -f "$RENOVATE" ]]; then
  fail "renovate.json is missing: nothing opens update or vulnerability pull requests for a bun.lock tree (Dependabot has no security updates for bun)"
elif ! jq -e 'type == "object"' "$RENOVATE" > /dev/null 2>&1; then
  fail "renovate.json is not a JSON object"
else
  RENOVATE_OK=1
  if jq -e '(.enabled != false) and ((has("enabledManagers") | not) or ((.enabledManagers | type) == "array" and (.enabledManagers | index("bun")) != null)) and ((.bun // {}) | .enabled != false)' "$RENOVATE" > /dev/null; then
    pass "renovate.json keeps the bun manager on"
  else
    fail "renovate.json turns Renovate or its bun manager off (enabled, enabledManagers or bun.enabled)"
  fi
  if jq -e '(.constraints.bun | type) == "string" and (.constraints.bun | length) > 0' "$RENOVATE" > /dev/null; then
    pass "renovate.json pins the Bun that writes the lock (constraints.bun $(jq -r '.constraints.bun' "$RENOVATE"))"
  else
    fail "renovate.json has no constraints.bun, so Renovate would re-lock with whatever Bun it ships"
  fi
  if jq -e '.osvVulnerabilityAlerts == true and ((.vulnerabilityAlerts // {}) | .enabled != false)' "$RENOVATE" > /dev/null; then
    pass "renovate.json keeps osvVulnerabilityAlerts and vulnerabilityAlerts on"
  else
    fail "renovate.json does not keep osvVulnerabilityAlerts and vulnerabilityAlerts on, so no fix pull request opens for an advisory in a bun.lock"
  fi
  hosted="$(jq -r '[(.extends // [])[] | strings | select(test("^(github|gitlab|bitbucket|gitea|forgejo|local)>"))] | join(", ")' "$RENOVATE")"
  if [[ -z "$hosted" ]]; then
    pass "renovate.json extends no repository-hosted preset (nothing a run here might fail to read)"
  else
    fail "renovate.json extends a repository-hosted preset ($hosted): a preset this public repository cannot read stops the whole Renovate run, and its ignorePaths are invisible to this guard"
  fi
  if jq -e '(.ignorePaths | type) == "array"' "$RENOVATE" > /dev/null; then
    pass "renovate.json sets its own ignorePaths ($(jq -r '.ignorePaths | length' "$RENOVATE") pattern(s))"
  else
    fail "renovate.json sets no ignorePaths, so config:recommended's list (**/examples/**, **/tests/** and more) decides which bun.lock trees Renovate skips"
  fi
  # What the description promises must be what Renovate can do. Renovate's bun manager reads each
  # package.json beside a bun.lock and not the lock, so a transitive dependency has no record and a
  # range such as ^4.17.20 is skipped by the OSV lookup (Renovate 45.24.6, lib/modules/manager/bun/
  # extract.ts and lib/workers/repository/process/vulnerabilities.ts). The description may not say
  # otherwise, and it must name what covers those dependencies: the OSV scan of the lock.
  desc="$(jq -r '(.description // []) | if type == "array" then join(" ") else tostring end' "$RENOVATE")"
  if grep -q -i -E 'gets its update and vulnerability pull requests|every vulnerability pull request' <<< "$desc"; then
    fail "renovate.json claims update and vulnerability pull requests for a tree that moves to bun.lock; Renovate opens none for a transitive or range-declared dependency"
  else
    pass "renovate.json does not claim vulnerability pull requests for every bun.lock dependency"
  fi
  if grep -q -i 'transitive' <<< "$desc" && grep -q -F 'osv-bun-locks.sh' <<< "$desc"; then
    pass "renovate.json says what covers a transitive or range-declared dependency (the OSV scan)"
  else
    fail "renovate.json does not say what covers a transitive or range-declared dependency (it must name transitive and osv-bun-locks.sh)"
  fi
fi

# ─── the tracked lockfiles ─────────────────────────────────────────────────
git_raw -C "$ROOT" ls-files > "$WORK/tracked.txt" 2> "$WORK/git.err" || cannot "git could not list the tracked files: $(head -n 1 "$WORK/git.err")"
reject_quoted_paths "$WORK/tracked.txt" "the tracked file list"
# A lockfile tracked where a gate does not look is dropped by every inventory below, so it is counted
# HERE, before the filter, and fails. Two rules, because the gates differ: the bun.lock scan and the
# update bot skip a node_modules path COMPONENT; the npm audit scripts (audit-gate.sh,
# audit-whole-tree.sh) skip any package-lock.json whose path CONTAINS "node_modules" (so
# packages/node_modules-tools/ is skipped too). The guard holds a lock to the rule of its own gate.
{
  grep -E '(^|/)node_modules/' "$WORK/tracked.txt" | grep -E '(^|/)(bun\.lockb?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|npm-shrinkwrap\.json)$' || true
  grep -E 'node_modules' "$WORK/tracked.txt" | grep -E '(^|/)package-lock\.json$' || true
} | sort -u > "$WORK/nm-locks.txt"
grep -v -E '(^|/)node_modules/' "$WORK/tracked.txt" > "$WORK/files.txt" || true
grep -E '(^|/)bun\.lock$' "$WORK/files.txt" > "$WORK/bun.txt" || true
# npm-all.txt is every tracked package-lock.json outside a node_modules directory (what "is this lock
# still tracked" is asked against); npm.txt is what the npm audit gate really audits, with no
# "node_modules" anywhere in the path (what "does this lock give coverage" is asked against).
grep -E '(^|/)package-lock\.json$' "$WORK/files.txt" > "$WORK/npm-all.txt" || true
grep -v 'node_modules' "$WORK/npm-all.txt" > "$WORK/npm.txt" || true
grep -E '(^|/)(bun\.lockb|pnpm-lock\.yaml|yarn\.lock|npm-shrinkwrap\.json)$' "$WORK/files.txt" > "$WORK/unread.txt" || true
BUN_N="$(grep -c . "$WORK/bun.txt" || true)"
NPM_N="$(grep -c . "$WORK/npm.txt" || true)"

# ─── 6. kinds no gate reads ────────────────────────────────────────────────
if [[ -s "$WORK/nm-locks.txt" ]]; then
  while IFS= read -r f; do
    fail "$f is a lockfile tracked at a path no gate reads (a node_modules component, or any package-lock.json path that contains node_modules, which the npm audit scripts skip)"
  done < "$WORK/nm-locks.txt"
else
  pass "no lockfile is tracked under node_modules"
fi
if [[ -s "$WORK/unread.txt" ]]; then
  while IFS= read -r f; do
    fail "$f is a lockfile no gate reads (the npm gate reads package-lock.json, the OSV scan reads bun.lock)"
  done < "$WORK/unread.txt"
else
  pass "no tracked lockfile of a kind no gate reads"
fi

# ─── 7. every bun.lock ─────────────────────────────────────────────────────
# Paths Renovate ignores: this repository's renovate.json, at the top level or under "bun" (check 5
# requires the top-level list to be set, so no preset's list applies). node_modules and dist are
# kept here whatever the file says: a lock there is never a tree Renovate should own.
printf '%s\n' '**/node_modules/**' '**/dist/**' > "$WORK/ignore.txt"
if [[ "$RENOVATE_OK" -eq 1 ]]; then
  jq -r '[(.ignorePaths // [])[], ((.bun // {}).ignorePaths // [])[]] | .[] | strings' "$RENOVATE" >> "$WORK/ignore.txt"
fi

# ignored_by <path>: prints the first ignore pattern that covers the path. A pattern with no glob
# character is matched as a path prefix or a path segment run; a glob is matched with ** crossing
# directories and * staying inside one. Over-matching is the safe side here: it fails the guard.
glob_to_re() {
  local g="$1" re="" c i=0
  local n="${#g}"
  while [[ "$i" -lt "$n" ]]; do
    c="${g:i:1}"
    if [[ "${g:i:3}" == '**/' ]]; then
      re+='(.*/)?'; i=$((i + 3)); continue
    elif [[ "${g:i:2}" == '**' ]]; then
      re+='.*'; i=$((i + 2)); continue
    fi
    case "$c" in
      '*') re+='[^/]*' ;;
      '?') re+='[^/]' ;;
      '.'|'+'|'^'|'$'|'('|')'|'{'|'}'|'|'|"\\") re+="\\$c" ;;
      *) re+="$c" ;;
    esac
    i=$((i + 1))
  done
  printf '%s' "$re"
}

ignored_by() {
  local path="$1" pat re
  while IFS= read -r pat; do
    [[ -n "$pat" ]] || continue
    if [[ "$pat" != *[\*\?\[]* ]]; then
      pat="${pat%/}"
      if [[ "$path" == "$pat" || "$path" == "$pat"/* || "/$path" == */"$pat"/* ]]; then
        printf '%s\n' "$pat"; return 0
      fi
      continue
    fi
    re="$(glob_to_re "$pat")"
    if [[ "$path" =~ ^${re}$ ]]; then
      printf '%s\n' "$pat"; return 0
    fi
  done < "$WORK/ignore.txt"
  return 1
}

if [[ "$BUN_N" -gt 0 ]]; then
  LISTED_OK=0
  if [[ -f "$SCAN" ]] && bash "$SCAN" --root "$ROOT" --list > "$WORK/scanned.txt" 2> "$WORK/list.err"; then
    LISTED_OK=1
  else
    fail "osv-bun-locks.sh --list did not answer, so no bun.lock can be shown to be scanned: $(head -n 1 "$WORK/list.err" 2> /dev/null)"
  fi
  while IFS= read -r lock; do
    dir="$(dirname "$lock")"
    manifest="package.json"
    [[ "$dir" == "." ]] || manifest="$dir/package.json"
    if [[ "$LISTED_OK" -eq 1 ]]; then
      if grep -q -x -F "$lock" "$WORK/scanned.txt"; then
        pass "$lock is scanned by the OSV scan"
      else
        fail "$lock is tracked but the OSV scan does not list it"
      fi
    fi
    if grep -q -x -F "$manifest" "$WORK/files.txt"; then
      pass "$lock has a tracked package.json beside it"
    else
      fail "$lock has no tracked package.json beside it, so Renovate's bun manager has nothing to update there"
    fi
    if pat="$(ignored_by "$lock")"; then
      fail "$lock is under a path Renovate ignores ($pat), so no update or vulnerability pull request opens for it"
    elif [[ "$RENOVATE_OK" -eq 1 ]]; then
      pass "$lock is not under a path Renovate ignores"
    fi
  done < "$WORK/bun.txt"
fi

# ─── 8. something is tracked ───────────────────────────────────────────────
if [[ "$BUN_N" -eq 0 && "$NPM_N" -eq 0 ]]; then
  fail "no bun.lock and no package-lock.json is tracked: an empty tree is not a covered tree"
else
  pass "$BUN_N bun.lock and $NPM_N package-lock.json file(s) are tracked"
fi

# ─── 9. the handover from the base ─────────────────────────────────────────
if [[ -n "$BASE" ]]; then
  git -C "$ROOT" rev-parse --verify --quiet "${BASE}^{commit}" > /dev/null 2>&1 \
    || cannot "the base ref '$BASE' does not resolve to a commit in $ROOT (fetch it first)"
  git_raw -C "$ROOT" ls-tree -r --name-only "$BASE" > "$WORK/base-all.txt" 2> "$WORK/git.err" \
    || cannot "git could not list the files at $BASE: $(head -n 1 "$WORK/git.err")"
  reject_quoted_paths "$WORK/base-all.txt" "the file list at $BASE"
  # Every base lock outside a node_modules directory, whether or not the npm gate could audit it: a
  # lock the base had and this tree lost is a removal to account for even at a path the audit skips.
  grep -E '(^|/)package-lock\.json$' "$WORK/base-all.txt" | grep -v -E '(^|/)node_modules/' > "$WORK/base-npm.txt" || true
  # git's own rename detection, base against this tree: old path <TAB> new path.
  git_raw -C "$ROOT" diff -M --name-status "$BASE" > "$WORK/name-status.txt" 2> "$WORK/git.err" \
    || cannot "git could not compare $BASE with the tree: $(head -n 1 "$WORK/git.err")"
  reject_quoted_paths "$WORK/name-status.txt" "the comparison with $BASE"
  awk -F'\t' '$1 ~ /^R/ {print $2 "\t" $3}' "$WORK/name-status.txt" > "$WORK/renames.txt"
  GONE=0
  while IFS= read -r lock; do
    [[ -n "$lock" ]] || continue
    grep -q -x -F "$lock" "$WORK/npm-all.txt" && continue
    GONE=$((GONE + 1))
    dir="$(dirname "$lock")"
    bun="bun.lock"; manifest="package.json"
    if [[ "$dir" != "." ]]; then bun="$dir/bun.lock"; manifest="$dir/package.json"; fi
    if grep -q -x -F "$bun" "$WORK/bun.txt"; then
      pass "$lock is gone and $bun replaces it"
    elif ! grep -q -x -F "$manifest" "$WORK/files.txt"; then
      moved_to="$(awk -F'\t' -v m="$manifest" '$1 == m {print $2; exit}' "$WORK/renames.txt")"
      if [[ -z "$moved_to" ]]; then
        pass "$lock is gone together with its package.json"
      elif [[ "$(basename "$moved_to")" != "package.json" ]]; then
        pass "$lock is gone and its package.json was renamed to $moved_to, which is not a package manifest (a retired package)"
      else
        moved_dir="$(dirname "$moved_to")"
        moved_bun="bun.lock"; moved_npm="package-lock.json"
        if [[ "$moved_dir" != "." ]]; then moved_bun="$moved_dir/bun.lock"; moved_npm="$moved_dir/package-lock.json"; fi
        if grep -q -x -F "$moved_bun" "$WORK/bun.txt" || grep -q -x -F "$moved_npm" "$WORK/npm.txt"; then
          pass "$lock is gone, its package.json moved to $moved_to, and a lock is tracked there"
        else
          fail "$lock is gone and its package.json moved to $moved_to, where no bun.lock is scanned and no package-lock.json is audited (a path with node_modules in it is skipped by the npm audit): the moved package would leave every dependency gate"
        fi
      fi
    else
      fail "$lock is in $BASE and gone here, with no tracked $bun in its place: the tree would leave every dependency gate"
    fi
  done < "$WORK/base-npm.txt"
  if [[ "$GONE" -eq 0 ]]; then
    pass "no package-lock.json that $BASE has is gone ($(grep -c . "$WORK/base-npm.txt" || true) compared)"
  fi
else
  echo "  note: no base ref, so the handover check (a removed package-lock.json needs a bun.lock) was not run"
fi

echo ""
echo "  $PASS passed, $FAIL failed"
if [[ "$FAIL" -gt 0 ]]; then
  echo "  RESULT: UNCOVERED (exit 1)."
  exit 1
fi
if [[ "$PASS" -eq 0 ]]; then
  echo "  RESULT: CANNOT CHECK (exit 2). No check ran."
  exit 2
fi
echo "  RESULT: covered (exit 0)."
