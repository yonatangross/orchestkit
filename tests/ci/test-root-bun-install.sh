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
#  10. dependabot.yml has no npm entry, and renovate.json keeps the root vitest
#      group (majors too) and minor and patch group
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

# 10. who updates the tree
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
mutant "a Dependabot npm entry" dependabot .github/dependabot.yml 's + "\n  - package-ecosystem: \"npm\"\n    directory: \"/\"\n    schedule:\n      interval: \"weekly\"\n"'
mutant "the root vitest group dropped" renovate renovate.json 's.replace("\"groupName\": \"root vitest\"", "\"groupName\": \"\"")'

exit "$FAILED"
