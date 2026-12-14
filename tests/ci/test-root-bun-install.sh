#!/usr/bin/env bash
# Test: the root workspace installs with Bun from bun.lock, and nothing that runs
# on a release, on a push to main or on a schedule still needs package-lock.json
# (Bun move, step 4, PR 3 of 3: the last npm tree).
#
#   1. bun.lock is tracked at the root and no package-lock.json is tracked anywhere
#   2. bun.lock lists every workspace package.json, with its dependency ranges
#   3. the root version is NOT in bun.lock, so a release bump of package.json
#      leaves the frozen install valid
#   4. release-please has no extra-file for a lockfile, and neither release
#      allowlist lets one onto the release PR
#   5. no workflow or composite-action step installs the root with npm, and every
#      root `bun install` is frozen, ignores scripts and runs after Setup Bun
#   6. no setup-node step asks for the npm cache (it exits 1 with no npm lock)
#   7. every job that publishes or holds a write token sets Bun up with no cache
#   8. bin/ci-setup.sh builds the hooks from a frozen bun.lock, never npm
#   9. no root npm script calls npx: on Windows Bun writes only .exe shims, npx looks
#      for an extensionless one, finds nothing and downloads a stranger's package
#      (`tsc` on npm is not the TypeScript compiler; seen on #5770)
#  10. nothing runs a bare `npm audit`: with no npm lock it answers ENOLOCK, and a reader
#      that takes a missing count as 0 then reports a clean tree (the Quality Report and
#      the nightly health report did, found in the review of #5770)
#  11. dependabot.yml has no npm entry, and renovate.json keeps the root vitest
#      group (majors too) and minor and patch group
#
# The last part runs the code that reports security counts, with a planted lodash 4.17.20,
# a dead scanner and an ENOLOCK report: a scan that did not happen reads "not measured".
#
# The second half breaks one rule at a time in a copy and requires a rejection
# that names the broken rule, so a copy that fails for another reason is not a pass.
# REPO_ROOT_UNDER_TEST points the whole test at another checkout.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT_UNDER_TEST:-$(cd "$SCRIPT_DIR/../.." && pwd)}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-root-bun.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/check.py" <<'PY'
import glob, json, os, re, sys, yaml

root = sys.argv[1]
bad = []
def path(p): return os.path.join(root, p)
def read(p):
    with open(path(p), encoding="utf-8") as f:
        return f.read()

# 1. lock files. The caller lists the tracked npm locks (a copy has no git).
if not os.path.exists(path("bun.lock")):
    bad.append("no-bun-lock: bun.lock is missing at the root")
npm_locks = [l for l in sys.argv[2].split("\n") if l]
if os.path.exists(path("package-lock.json")) and "package-lock.json" not in npm_locks:
    npm_locks.append("package-lock.json")
if npm_locks:
    bad.append("npm-lock: package-lock.json is still tracked: " + ", ".join(npm_locks))

# 2 and 3. what the lock says about the workspaces
DEP_KEYS = ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")
if os.path.exists(path("bun.lock")):
    lock = json.loads(re.sub(r",(\s*[}\]])", r"\1", read("bun.lock")))
    ws = lock["workspaces"]
    pkg = json.loads(read("package.json"))
    want = {""}
    for pattern in pkg.get("workspaces", []):
        for manifest in glob.glob(path(os.path.join(pattern, "package.json"))):
            want.add(os.path.relpath(os.path.dirname(manifest), root))
    if set(ws) != want:
        bad.append(f"workspaces: bun.lock lists {sorted(ws)}, the tree has {sorted(want)}")
    for name in sorted(set(ws) & want):
        manifest = json.loads(read(os.path.join(name, "package.json")))
        for key in DEP_KEYS:
            if (ws[name].get(key) or {}) != (manifest.get(key) or {}):
                bad.append(f"workspaces: bun.lock is stale for {name or '(root)'} {key}")
    if "version" in ws.get("", {}):
        bad.append("root-version: bun.lock carries the root version, so a release bump would leave it stale")

# 4. the release path
cfg = json.loads(read(".release-please-config.json"))
for entry in cfg["packages"]["."]["extra-files"]:
    p = entry["path"] if isinstance(entry, dict) else entry
    if os.path.basename(p) in ("package-lock.json", "bun.lock"):
        bad.append(f"release-extra-file: release-please is told to stamp {p}")
    elif not os.path.exists(path(p)):
        bad.append(f"release-extra-file: release-please is told to stamp {p}, which does not exist")
m = re.search(r"ALLOWED='([^']+)'", read(".github/workflows/release-please.yml"))
if not m:
    bad.append("release-allowlist: the ALLOWED pattern is gone from release-please.yml")
elif re.search(m.group(1), "package-lock.json") or re.search(m.group(1), "bun.lock"):
    bad.append("release-allowlist: release-please.yml lets a root lockfile onto the release PR")
for line in read("scripts/ci/rp-diff-gate-allowlist.txt").splitlines():
    line = line.strip()
    if line and not line.startswith("#") and (re.search(line, "package-lock.json") or re.search(line, "bun.lock")):
        bad.append("release-allowlist: rp-diff-gate-allowlist.txt lets a root lockfile skip the suites")

# 5, 6 and 7. every workflow and composite action
NPM = re.compile(r"\bnpm\s+(ci|install|i)\b(?P<rest>[^&|;\n]*)")
# npm used on purpose: a global tool, a throwaway project, the published path.
NPM_OK = re.compile(r"(^|\s)(-g|--global)\b|--prefix\s+\"?\$(proof_dir|dir)\b|\$GITHUB_WORKSPACE/\$TGZ")
BUN = re.compile(r"\bbun\s+install\b(?P<rest>[^&|;)\n]*)")
NO_CACHE = {"release.yml", "publish-hook-contract-npm.yml", "skill-autobuild.yml", "release-please.yml"}
root_installs = 0
files = sorted(glob.glob(path(".github/workflows/*.y*ml")) + glob.glob(path(".github/actions/*/action.y*ml")))
for f in files:
    rel = os.path.relpath(f, root)
    wf = yaml.safe_load(read(rel)) or {}
    jobs = list((wf.get("jobs") or {}).items()) or [("composite", wf.get("runs") or {})]
    for job_id, job in jobs:
        ready = False
        for step in job.get("steps") or []:
            uses = str(step.get("uses", ""))
            opts = step.get("with") or {}
            if uses.startswith("oven-sh/setup-bun@") or uses == "./.github/actions/setup":
                ready = True
            if uses.startswith("oven-sh/setup-bun@") and os.path.basename(rel) in NO_CACHE and opts.get("no-cache") is not True:
                bad.append(f"bun-cache: {rel} {job_id} sets Bun up without no-cache: true")
            if uses.startswith("actions/setup-node@") and opts.get("cache") == "npm":
                bad.append(f"npm-cache: {rel} {job_id} asks setup-node for the npm cache, which exits 1 with no npm lock")
            run = "\n".join(l for l in str(step.get("run", "")).splitlines() if not l.lstrip().startswith("#"))
            for hit in NPM.finditer(run):
                if not NPM_OK.search(hit.group("rest")):
                    bad.append(f"npm-install: {rel} {job_id} runs {hit.group(0).strip()}")
            where = str(step.get("working-directory", ""))
            if where or re.search(r"\bcd\s+\S+", run):
                continue
            for hit in BUN.finditer(run):
                root_installs += 1
                if "--frozen-lockfile" not in hit.group("rest") or "--ignore-scripts" not in hit.group("rest"):
                    bad.append(f"bun-flags: {rel} {job_id} runs a root bun install without --frozen-lockfile --ignore-scripts")
                if not ready:
                    bad.append(f"bun-missing: {rel} {job_id} runs bun install before Setup Bun")
if root_installs < 10:
    bad.append(f"root-installs: found {root_installs} root bun install steps, expected at least 10; the scan or the workflows changed")

# 8. the hooks build inside ci-setup.sh
setup = "\n".join(l for l in read("bin/ci-setup.sh").splitlines() if not l.lstrip().startswith("#"))
if NPM.search(setup) or "bun install --frozen-lockfile --ignore-scripts" not in setup:
    bad.append("ci-setup: bin/ci-setup.sh does not install the hooks from the frozen bun.lock")

# 9. npx in a root script
for name, script in json.loads(read("package.json"))["scripts"].items():
    if re.search(r"\bnpx\b", script):
        bad.append(f"npx-script: package.json script {name} calls npx, which cannot see a Bun-installed binary on Windows")

# 10. npm audit outside the one wrapper that reads its errors
AUDIT = re.compile(r"\bnpm\s+audit\b[^\"'\n]*--json")
readers = files + sorted(glob.glob(path("scripts/*.*")) + glob.glob(path("scripts/ci/*.*")) + glob.glob(path(".github/scripts/*.sh")))
for f in readers:
    rel = os.path.relpath(f, root)
    if os.path.basename(rel) == "npm-audit-with-retry.sh" or not os.path.isfile(f):
        continue
    for n, line in enumerate(read(rel).splitlines(), 1):
        if AUDIT.search(line) and not line.lstrip().startswith(("#", "//", "*")):
            bad.append(f"npm-audit: {rel}:{n} runs npm audit, which answers ENOLOCK with no npm lock; use .github/scripts/osv-counts.sh")
if re.search(r"report\.security\.", read(".github/workflows/ci-report.yml")):
    bad.append("npm-audit: ci-report.yml renders its own security counts; use report.securityLabel, which can say not measured")

# 11. who updates the tree
for u in yaml.safe_load(read(".github/dependabot.yml"))["updates"]:
    if u["package-ecosystem"] == "npm":
        bad.append(f"dependabot: dependabot.yml still has an npm entry for {u.get('directory')}")
rules = [r for r in json.loads(read("renovate.json"))["packageRules"] if "package.json" in r.get("matchFileNames", [])]
if not any({"vitest", "@vitest/**"} <= set(r.get("matchPackageNames", [])) and r.get("groupName")
           and r.get("separateMajorMinor") is False for r in rules):
    bad.append("renovate: renovate.json has no root vitest group with majors")
if not any(r.get("groupName") and sorted(r.get("matchUpdateTypes", [])) == ["minor", "patch"]
           and {"!vitest", "!@vitest/**"} <= set(r.get("matchPackageNames", [])) for r in rules):
    bad.append("renovate: renovate.json has no root minor and patch group")

for b in bad:
    print("  -", b)
sys.exit(1 if bad else 0)
PY

FAILED=0
ok()  { echo "  PASS: $1"; }
bad() { echo "  FAIL: $1"; FAILED=1; }

echo "=== the root workspace installs with Bun ==="
if ! NPM_LOCKS="$(git -C "$REPO_ROOT" -c core.quotePath=false ls-files 'package-lock.json' '*/package-lock.json')"; then
    bad "git could not list the tracked files of $REPO_ROOT"
    exit 1
fi
if python3 "$TMP/check.py" "$REPO_ROOT" "$NPM_LOCKS" > "$TMP/out" 2>&1; then
    ok "the tree passes every rule"
else
    bad "the tree breaks a rule:"
    cat "$TMP/out"
    # Mutants only mean something against a tree that passes.
    exit 1
fi

copy() {
    local d="$TMP/$1" w
    mkdir -p "$d/.github" "$d/scripts/ci" "$d/bin"
    cp -R "$REPO_ROOT/.github/workflows" "$REPO_ROOT/.github/actions" "$REPO_ROOT/.github/dependabot.yml" "$d/.github/"
    cp "$REPO_ROOT/bun.lock" "$REPO_ROOT/package.json" "$REPO_ROOT/renovate.json" "$REPO_ROOT/.release-please-config.json" "$d/"
    cp "$REPO_ROOT/scripts/ci/rp-diff-gate-allowlist.txt" "$d/scripts/ci/"
    cp "$REPO_ROOT/scripts/generate-ci-report.ts" "$d/scripts/"
    cp "$REPO_ROOT/bin/ci-setup.sh" "$d/bin/"
    for w in "$REPO_ROOT"/packages/*/package.json; do
        mkdir -p "$d/packages/$(basename "$(dirname "$w")")"
        cp "$w" "$d/packages/$(basename "$(dirname "$w")")/"
    done
    # every extra-file exists in a copy, so rule 4 judges the config and not the copy
    while IFS= read -r w; do
        [[ -e "$d/$w" ]] || { mkdir -p "$(dirname "$d/$w")"; : > "$d/$w"; }
    done < <(jq -r '.packages["."]["extra-files"][].path' "$REPO_ROOT/.release-please-config.json")
    echo "$d"
}

# mutant <label> <rule tag the output must name> <file> <python expression over s>
mutant() {
    local d
    d="$(copy "m$((++N))")"
    if ! python3 - "$d/$3" "$4" <<'PY'
import json, re, sys
p, expr = sys.argv[1:]
s = open(p, encoding="utf-8").read()
t = eval(expr, {"json": json, "re": re, "s": s})
if t == s:
    sys.exit("the mutation changed nothing")
open(p, "w", encoding="utf-8").write(t)
PY
    then bad "$1: the mutation did not apply"; return; fi
    if python3 "$TMP/check.py" "$d" "" > "$TMP/out" 2>&1; then
        bad "mutant accepted: $1"
    elif grep -q -- "- $2:" "$TMP/out"; then
        ok "mutant rejected: $1"
    else
        bad "mutant rejected for another reason (wanted $2): $1"; cat "$TMP/out"
    fi
}
N=0

d="$(copy control)"
if python3 "$TMP/check.py" "$d" "" > "$TMP/out" 2>&1; then ok "control: an unchanged copy passes"; else bad "control: an unchanged copy fails"; cat "$TMP/out"; fi
printf '{}\n' > "$d/package-lock.json"
if python3 "$TMP/check.py" "$d" "" > "$TMP/out" 2>&1; then bad "mutant accepted: package-lock.json is back"
elif grep -q -- "- npm-lock:" "$TMP/out"; then ok "mutant rejected: package-lock.json is back"
else bad "package-lock.json is back: rejected for another reason"; fi

VC=.github/workflows/version-check.yml
mutant "a dependency range the lock does not have" workspaces package.json 's.replace("\"typescript\": \"^7", "\"typescript\": \"^6")'
mutant "a root version in bun.lock" root-version bun.lock 's.replace("\"name\": \"orchestkit\",", "\"name\": \"orchestkit\", \"version\": \"1.0.0\",", 1)'
mutant "a lockfile extra-file" release-extra-file .release-please-config.json 's.replace("\"path\": \"package.json\"", "\"path\": \"package-lock.json\"", 1)'
mutant "a lockfile allowed on the release branch" release-allowlist .github/workflows/release-please.yml 's.replace("|package\\.json|", "|package\\.json|package-lock\\.json|", 1)'
mutant "a lockfile in the release diff allowlist" release-allowlist scripts/ci/rp-diff-gate-allowlist.txt 's + "^package-lock\\.json$\n"'
mutant "npm ci back in a workflow" npm-install "$VC" 're.sub(r"bun install --frozen-lockfile --ignore-scripts", "npm ci", s, count=1)'
mutant "an unfrozen root install" bun-flags "$VC" 's.replace("bun install --frozen-lockfile", "bun install", 1)'
mutant "a root install with no Setup Bun" bun-missing "$VC" 's.replace("oven-sh/setup-bun@", "example/not-bun@")'
mutant "the npm cache back in setup-node" npm-cache "$VC" 's.replace("node-version-file: .nvmrc", "node-version-file: .nvmrc\n          cache: npm", 1)'
mutant "a cached Bun in the release job" bun-cache .github/workflows/release.yml 's.replace("no-cache: true", "no-cache: false", 1)'
mutant "ci-setup.sh back on npm" ci-setup bin/ci-setup.sh 's.replace("bun install --frozen-lockfile --ignore-scripts", "npm install")'
mutant "npx back in a root script" npx-script package.json 's.replace("cd src/hooks && npm run typecheck --", "cd src/hooks && npx tsc --noEmit")'
mutant "npm audit back in the Quality Report" npm-audit .github/workflows/ci-report.yml 's.replace("bash .github/scripts/osv-counts.sh", "npm audit --json", 1)'
mutant "npm audit back in the health report" npm-audit .github/workflows/claude-health.yml 's.replace("bash .github/scripts/osv-counts.sh", "npm audit --json", 1)'
mutant "npm audit back in the report generator" npm-audit scripts/generate-ci-report.ts 's.replace("bash .github/scripts/osv-counts.sh", "npm audit --json", 1)'
mutant "a hand-made security row in the PR comment" npm-audit .github/workflows/ci-report.yml 's.replace("${report.securityLabel}", "${report.security.critical} critical")'
mutant "a Dependabot npm entry" dependabot .github/dependabot.yml 's + "\n  - package-ecosystem: \"npm\"\n    directory: \"/\"\n    schedule:\n      interval: \"weekly\"\n"'
mutant "the root vitest group dropped" renovate renovate.json 's.replace("\"groupName\": \"root vitest\"", "\"groupName\": \"\"")'

# ── the security counts, run for real ───────────────────────────────────────
echo "=== a scan that did not happen is never a clean count ==="
COUNTS="$REPO_ROOT/.github/scripts/osv-counts.sh"
is() { if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (wanted $3, got $2)"; fi; }

# tree <name> <lock source>: a git repo with one tracked bun.lock
tree() {
    local d="$TMP/tree-$1"
    mkdir -p "$d"; git -C "$d" init -q; cp "$2" "$d/bun.lock"; git -C "$d" add -A; echo "$d"
}
# The scanner stub gives osv-scanner's live answer of 2026-12-12: lodash 4.17.20 has two high and
# two moderate advisories (OSV counts advisories; npm audit counted packages, so it said 1 high).
# Any other lock is clean. STUB_FAIL makes it die.
cat > "$TMP/osv-stub" <<'STUB'
#!/usr/bin/env bash
[[ -z "${STUB_FAIL:-}" ]] || { echo "dial tcp: no route to host" >&2; exit 127; }
while [[ $# -gt 0 ]]; do
    case "$1" in --lockfile) lock="${2#bun.lock:}"; shift 2 ;; --output-file) out="$2"; shift 2 ;; *) shift ;; esac
done
if grep -q 'lodash@4.17.20' "$lock"; then
    jq -n '{results: [{packages: [{package: {name: "lodash", version: "4.17.20"}, groups: [],
      vulnerabilities: [({id: ("GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc"), database_specific: {severity: "HIGH"}}),
        ({id: ("GHSA-29mw-wpgm-hmr9", "GHSA-xxjr-mmjv-4gpg"), database_specific: {severity: "MODERATE"}})]}]}]}' > "$out"
    exit 1
fi
jq -n '{results: [{packages: [{package: {name: "safe", version: "1.0.0"}, groups: []}]}]}' > "$out"
STUB
chmod +x "$TMP/osv-stub"
PLANTED="$(tree planted "$REPO_ROOT/tests/security/fixtures/bun-osv-planted/bun.lock.fixture")"
CLEAN="$(tree clean "$REPO_ROOT/bun.lock")"
EMPTY="$TMP/tree-empty"; mkdir -p "$EMPTY"; git -C "$EMPTY" init -q
counts() { ORK_OSV_SCANNER="${STUB:-$TMP/osv-stub}" ORK_OSV_ATTEMPTS=1 bash "$COUNTS" --root "$1" 2>/dev/null || true; }

is "planted lodash counts 2 high and 2 medium" "$(counts "$PLANTED" | jq -c '[.measured,.critical,.high,.medium,.low]' 2>/dev/null || true)" "[true,0,2,2,0]"
is "a clean tree is measured, with its tree count" "$(counts "$CLEAN" | jq -c '[.measured,.high,.trees]' 2>/dev/null || true)" "[true,0,1]"
is "a dead scanner is not measured" "$(STUB_FAIL=1 counts "$PLANTED" | jq -c '[.measured,has("high")]' 2>/dev/null || true)" "[false,false]"
is "a missing scanner is not measured" "$(STUB=/nonexistent/osv counts "$CLEAN" | jq -c '[.measured,has("high")]' 2>/dev/null || true)" "[false,false]"
is "a tree with no lockfile is not measured" "$(counts "$EMPTY" | jq -c '.measured' 2>/dev/null || true)" "false"

# report <security json, or - for unset>: "<status> <score> <label>" from the real generator
report() {
    local d
    d="$(mktemp -d "$TMP/report.XXXXXX")"
    local -a env_args=(CI_BUILD_STATUS=success CI_COMMIT_SHA=abcdef0 CI_BRANCH=b
        CI_TEST_RESULTS='{"passed":1,"failed":0,"skipped":0,"total":0,"failures":[]}'
        CI_LINT_RESULTS='{"errors":0,"warnings":0,"files":1,"issues":[]}')
    [[ "$1" == "-" ]] || env_args+=(CI_SECURITY_RESULTS="$1")
    ( cd "$d" && env -u CI_SECURITY_RESULTS "${env_args[@]}" node "$REPO_ROOT/scripts/generate-ci-report.ts" --output r.html > /dev/null 2>&1 ) || true
    jq -r '"\(.overallStatus) \(.score) \(.securityLabel)"' "$d/r.json" 2>/dev/null || echo "no report"
    grep -h '| Security |' "$d/r.md" >> "$TMP/security-rows.txt" 2>/dev/null || true
    cp "$d/r.html" "$TMP/last.html" 2>/dev/null || true
}
: > "$TMP/security-rows.txt"
is "the report shows the planted advisory" "$(report "$(counts "$PLANTED")")" "warning 86 ⚠️ 0 critical, 2 high, 2 medium, 0 low (OSV scan, 1 bun.lock tree)"
is "a measured clean tree stays at 100" "$(report "$(counts "$CLEAN")")" "success 100 ✅ 0 critical, 0 high, 0 medium, 0 low (OSV scan, 1 bun.lock tree)"
WANT='warning 90 ⚠️ not measured'
for input in "$(STUB_FAIL=1 counts "$PLANTED")" \
    '{"error":{"code":"ENOLOCK","summary":"This command requires an existing lockfile."}}' \
    '{"critical":0,"high":0,"medium":0,"low":0,"vulnerabilities":[]}' \
    '{"measured":true,"critical":0,"high":0}' 'not json' '' '-'; do
    got="$(report "$input")"
    is "not measured and 10 points off for input: ${input:0:40}" "${got:0:${#WANT}}" "$WANT"
done
# Match the scan's own words: tests and coverage can be "not measured" too.
is "the HTML says not measured, in the tile and the panel" "$(grep -cE 'Vulnerabilities not measured|no counts: not measured' "$TMP/last.html" 2>/dev/null || true)" "2"
is "no row prints a count it did not measure" "$(grep 'not measured' "$TMP/security-rows.txt" | grep -c 'critical' || true)" "0"

# The real workflow steps, under bash -e as the runner runs them.
step_run() {
    python3 - "$REPO_ROOT/.github/workflows/$1" "$2" <<'PY'
import sys, yaml
for job in yaml.safe_load(open(sys.argv[1]))["jobs"].values():
    for step in job["steps"]:
        if step.get("name") == sys.argv[2]:
            print(step["run"])
            sys.exit(0)
sys.exit(f"no step named {sys.argv[2]}")
PY
}
step_run ci-report.yml "Run security scan" > "$TMP/ci-step.sh"
step_run claude-health.yml "Collect repository data" > "$TMP/health-step.sh"
mkdir -p "$TMP/bin"
printf '#!/usr/bin/env bash\necho 0\n' > "$TMP/bin/gh"
chmod +x "$TMP/bin/gh"
# run_step <script> [VAR=value]...: runs it in the repo, its outputs land in $TMP/step
run_step() {
    local script="$1"
    shift
    rm -rf "$TMP/step"
    mkdir -p "$TMP/step"
    if ( cd "$REPO_ROOT" && env PATH="$TMP/bin:$PATH" REPO=o/r RUNNER_TEMP="$TMP/step" GITHUB_OUTPUT="$TMP/step/out" \
        GITHUB_STEP_SUMMARY="$TMP/step/summary" ORK_OSV_ATTEMPTS=1 ORK_OSV_SCANNER="$TMP/osv-stub" "$@" bash -e "$script" > "$TMP/step/log" 2>&1 ); then
        echo ran
    else
        echo failed
    fi
}
handed() { sed -n 's/^results=//p' "$TMP/step/out" 2>/dev/null; }
TREES="$(git -C "$REPO_ROOT" ls-files 'bun.lock' '*/bun.lock' | grep -c .)"
is "the Quality Report step survives a dead scanner" "$(run_step "$TMP/ci-step.sh" STUB_FAIL=1)" "ran"
is "...and hands over not measured" "$(handed | jq -c '[.measured,has("high")]' 2>/dev/null || true)" "[false,false]"
run_step "$TMP/ci-step.sh" > /dev/null
is "the Quality Report step reads every tracked bun.lock" "$(handed | jq -c '[.measured,.trees]' 2>/dev/null || true)" "[true,$TREES]"
is "the health collector survives a dead scanner" "$(run_step "$TMP/health-step.sh" STUB_FAIL=1)" "ran"
is "...and gives the model null, not zeros" "$(jq -c '.vulnerabilities' < "$TMP/step/health-data.json" 2>/dev/null || true)" "null"
is "...and the run summary says so" "$(grep -c 'not measured' "$TMP/step/summary" 2>/dev/null || true)" "1"
run_step "$TMP/health-step.sh" > /dev/null
is "the health collector passes measured counts" "$(jq -c '[.vulnerabilities.critical,.vulnerabilities.high,.vulnerabilities.trees]' < "$TMP/step/health-data.json" 2>/dev/null || true)" "[0,0,$TREES]"

exit "$FAILED"
