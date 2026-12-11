#!/usr/bin/env bash
# Test: Renovate's PRs stand down the same two PR gates Dependabot's do, and
# nothing else does.
#
# #5748 moved orchestkit-demos (and before it the mods trees) from Dependabot to
# Renovate. Renovate's security PRs (#5755, #5756) then failed "Check Version
# Bump & Changelog" and "Visual-Style PR Lint", which both exempt dependabot[bot]
# and did not know renovate[bot]. The exemption is keyed on the PR author login
# from the event payload (github.event.pull_request.user.login), which a human
# cannot set, and on Renovate's own renovate/ branch prefix. A human PR on a
# renovate/ branch, and renovate[bot] on any other branch, are still checked.
#
# The real step scripts are read out of the workflow YAML and run under
# `bash -e`, as the runner does, with the env the workflow passes them.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-renovate-gates.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
FAILED=0

# step_script <workflow> <step id> <out file>: the step's run: block, verbatim.
step_script() {
    python3 - "$1" "$2" "$3" <<'PY'
import sys, yaml
wf, sid, out = sys.argv[1:]
doc = yaml.safe_load(open(wf))
for job in (doc.get("jobs") or {}).values():
    for step in job.get("steps") or []:
        if step.get("id") == sid:
            open(out, "w").write(step["run"])
            sys.exit(0)
sys.exit(f"no step with id {sid} in {wf}")
PY
}

check() { if [[ "$2" == "$3" ]]; then echo "  PASS: $1"; else echo "  FAIL: $1 (wanted $3, got $2)"; FAILED=1; fi; }

# ── Visual-Style PR Lint: the bot-check step ────────────────────────────────
step_script "$REPO_ROOT/.github/workflows/visual-style-lint.yml" bot-check "$TMP/vs.sh"
vs_skip() {  # <author> <head ref> -> the skip output the step wrote
    local out="$TMP/vs.out"
    : > "$out"
    PR_AUTHOR="$1" HEAD_REF="$2" PR_LABELS='[]' GITHUB_OUTPUT="$out" bash -e "$TMP/vs.sh" > /dev/null 2>&1 || { echo "step-error"; return; }
    sed -n 's/^skip=//p' "$out"
}

# ── Check Version Bump & Changelog: the check_required step ─────────────────
# A fixture repo whose PR diff holds a code file, so a step that does not stand
# down reaches "skip=false" (a bump is required).
FIX="$TMP/repo"
mkdir -p "$FIX/scripts/ci"
cp "$REPO_ROOT/scripts/ci/version-skip-pattern.sh" "$FIX/scripts/ci/"
git -C "$FIX" init -q -b main
git -C "$FIX" -c user.email=t@t -c user.name=t -c commit.gpgsign=false -c core.hooksPath=/dev/null add -A
git -C "$FIX" -c user.email=t@t -c user.name=t -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm base
git -C "$FIX" update-ref refs/remotes/origin/main HEAD
git -C "$FIX" checkout -q -b pr
printf 'x\n' > "$FIX/code.js"
git -C "$FIX" -c user.email=t@t -c user.name=t -c commit.gpgsign=false -c core.hooksPath=/dev/null add -A
git -C "$FIX" -c user.email=t@t -c user.name=t -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm change
step_script "$REPO_ROOT/.github/workflows/version-check.yml" check_required "$TMP/vc.sh"
vc_skip() {  # <author> <branch> -> the skip output the step wrote
    local out="$TMP/vc.out"
    : > "$out"
    ( cd "$FIX" && PR_AUTHOR="$1" BRANCH_NAME="$2" GITHUB_OUTPUT="$out" bash -e "$TMP/vc.sh" > /dev/null 2>&1 ) || { echo "step-error"; return; }
    sed -n 's/^skip=//p' "$out"
}

echo "=== Renovate PRs stand down the Dependabot-exempt gates ==="
check "visual-style: renovate[bot] on renovate/ skips"       "$(vs_skip 'renovate[bot]' renovate/npm-minimatch-vulnerability)" true
check "visual-style: dependabot[bot] still skips"            "$(vs_skip 'dependabot[bot]' dependabot/npm_and_yarn/x)" true
check "visual-style: a human is linted"                      "$(vs_skip alice feat/x)" false
check "visual-style: a human on renovate/ is linted"         "$(vs_skip alice renovate/npm-ajv-vulnerability)" false
check "visual-style: renovate[bot] off renovate/ is linted"  "$(vs_skip 'renovate[bot]' feat/x)" false
check "visual-style: a look-alike login is linted"           "$(vs_skip 'renovate-bot' renovate/x)" false

check "version: renovate[bot] on renovate/ skips"            "$(vc_skip 'renovate[bot]' renovate/npm-minimatch-vulnerability)" true
check "version: a human on a bare branch is enforced"        "$(vc_skip alice hotfix-1)" false
check "version: a human on renovate/ is enforced"            "$(vc_skip alice renovate/npm-ajv-vulnerability)" false
check "version: renovate[bot] on a bare branch is enforced"  "$(vc_skip 'renovate[bot]' hotfix-1)" false
check "version: a look-alike login is enforced"              "$(vc_skip 'renovate-bot' renovate/x)" false

exit "$FAILED"
