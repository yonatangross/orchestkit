#!/usr/bin/env bash
# Test: docs/site installs with Bun from bun.lock, and the update policy it had
# under Dependabot is kept by Renovate (Bun move, step 4, PR 2 of 3).
#
#   1. docs/site/bun.lock is tracked and docs/site/package-lock.json is gone
#   2. docs/site/scripts/install-deps.sh (the one installer for Vercel, docs.yml
#      and tests/unit/test-mdx-compile.sh) installs `bun install --frozen-lockfile`
#      first and never runs npm ci or npm install
#   3. docs.yml installs docs/site through that script, after a Setup Bun step,
#      and vercel-install.sh pins the same Bun release as that step
#   4. no step in any workflow or composite action runs npm ci or npm install in
#      docs/site, whether by working-directory, cd or --prefix
#   5. dependabot.yml has no npm entry for /docs/site
#   6. renovate.json keeps the docs/site vitest group (majors too) and the
#      minor and patch group
#
# The second half breaks one rule at a time in a copy and requires a rejection.
# REPO_ROOT_UNDER_TEST points the whole test at another checkout.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT_UNDER_TEST:-$(cd "$SCRIPT_DIR/../.." && pwd)}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-docs-site-bun.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/check.py" <<'PY'
import glob, json, os, re, sys, yaml

root = sys.argv[1]
bad = []
def read(p):
    with open(os.path.join(root, p), encoding="utf-8") as f:
        return f.read()

if not os.path.exists(os.path.join(root, "docs/site/bun.lock")):
    bad.append("docs/site/bun.lock is missing")
if os.path.exists(os.path.join(root, "docs/site/package-lock.json")):
    bad.append("docs/site/package-lock.json is still there")

NPM = re.compile(r"\bnpm\s+(ci|install|i)\b")
installer = read("docs/site/scripts/install-deps.sh")
code = "\n".join(l for l in installer.splitlines() if not l.lstrip().startswith("#"))
if not re.search(r'"\$\{BUN\[@\]\}" install --frozen-lockfile|\bbun install --frozen-lockfile', code):
    bad.append("install-deps.sh does not run bun install --frozen-lockfile")
if NPM.search(code):
    bad.append("install-deps.sh still runs npm ci or npm install")

doc = yaml.safe_load(read(".github/workflows/docs.yml"))
installs = 0
ci_pins = set()
for job_id, job in doc["jobs"].items():
    bun_ready = False
    for step in job.get("steps", []):
        if str(step.get("uses", "")).startswith("oven-sh/setup-bun@"):
            bun_ready = True
            ci_pins.add(str((step.get("with") or {}).get("bun-version", "")))
        if step.get("working-directory") != "docs/site":
            continue
        run = str(step.get("run", ""))
        if "install-deps.sh" in run or "npm run setup" in run:
            installs += 1
            if not bun_ready:
                bad.append(f"docs.yml {job_id}: docs/site install before Setup Bun")
if installs != 1:
    bad.append(f"docs.yml: expected one docs/site install, found {installs}")

# Vercel runs the Bun pinned in vercel-install.sh; it must be the one CI pins.
m = re.search(r'ORK_BUN="bun x bun@([0-9.]+)"', read("docs/site/scripts/vercel-install.sh"))
if not m:
    bad.append("vercel-install.sh does not pin a Bun release with bun x bun@<version>")
elif ci_pins != {m.group(1)}:
    bad.append(f"vercel-install.sh pins bun@{m.group(1)}, docs.yml Setup Bun pins {sorted(ci_pins)}")

def default_dir(node):
    return str(((node.get("defaults") or {}).get("run") or {}).get("working-directory", ""))
TARGET = re.compile(r"(^|[\s/])docs/site(/|\s|$)")
paths = glob.glob(os.path.join(root, ".github/workflows/*.y*ml")) + glob.glob(os.path.join(root, ".github/actions/*/action.y*ml"))
for path in sorted(paths):
    rel = os.path.relpath(path, root)
    wf = yaml.safe_load(read(rel)) or {}
    jobs = list((wf.get("jobs") or {}).items()) or [("composite", wf.get("runs") or {})]
    for job_id, job in jobs:
        for step in job.get("steps") or []:
            run = str(step.get("run", ""))
            where = str(step.get("working-directory") or default_dir(job) or default_dir(wf))
            for line in run.splitlines():
                if not NPM.search(line):
                    continue
                if where == "docs/site" or where.startswith("docs/site/") or TARGET.search(line):
                    bad.append(f"{rel}: {job_id} runs npm ci or install in docs/site")

deps = yaml.safe_load(read(".github/dependabot.yml"))
for u in deps["updates"]:
    dirs = [u.get("directory")] + list(u.get("directories") or [])
    if u["package-ecosystem"] == "npm" and "/docs/site" in dirs:
        bad.append("dependabot.yml still has an npm entry for /docs/site")

rules = [r for r in json.loads(read("renovate.json")).get("packageRules", [])
         if "docs/site/**" in r.get("matchFileNames", [])]
if not any(set(r.get("matchPackageNames", [])) >= {"vitest", "@vitest/**"} and r.get("groupName")
           and r.get("separateMajorMinor") is False for r in rules):
    bad.append("renovate.json lost the docs/site vitest group (majors included)")
if not any(r.get("groupName") and sorted(r.get("matchUpdateTypes", [])) == ["minor", "patch"]
           and {"!vitest", "!@vitest/**"} <= set(r.get("matchPackageNames", [])) for r in rules):
    bad.append("renovate.json lost the docs/site minor and patch group")

for b in bad:
    print("  -", b)
sys.exit(1 if bad else 0)
PY

FAILED=0
check() {  # <label> <want: pass|fail> <root>
    if python3 "$TMP/check.py" "$3" > "$TMP/out" 2>&1; then got=pass; else got=fail; fi
    if [[ "$got" == "$2" ]]; then echo "  PASS: $1"; else echo "  FAIL: $1 (wanted $2, got $got)"; cat "$TMP/out"; FAILED=1; fi
}

echo "=== docs/site installs with Bun ==="
check "the tree passes" pass "$REPO_ROOT"

# copy <name>: a fresh copy of the files the check reads.
copy() {
    local d="$TMP/$1"
    mkdir -p "$d/.github/workflows" "$d/.github/actions" "$d/docs/site/scripts"
    cp "$REPO_ROOT"/.github/workflows/*.y*ml "$d/.github/workflows/"
    cp -R "$REPO_ROOT"/.github/actions/. "$d/.github/actions/"
    cp "$REPO_ROOT/.github/dependabot.yml" "$REPO_ROOT/renovate.json" "$d/"
    mv "$d/dependabot.yml" "$d/.github/"
    cp "$REPO_ROOT/docs/site/scripts/install-deps.sh" "$REPO_ROOT/docs/site/scripts/vercel-install.sh" "$d/docs/site/scripts/"
    [[ -f "$REPO_ROOT/docs/site/bun.lock" ]] && cp "$REPO_ROOT/docs/site/bun.lock" "$d/docs/site/"
    echo "$d"
}

if [[ -f "$REPO_ROOT/docs/site/bun.lock" ]]; then
    d="$(copy lock)"; printf '{}\n' > "$d/docs/site/package-lock.json"
    check "a package-lock.json beside bun.lock is rejected" fail "$d"

    d="$(copy installer)"; sed -i.bak 's/"${BUN\[@\]}" install --frozen-lockfile/npm ci/' "$d/docs/site/scripts/install-deps.sh"
    check "an installer back on npm is rejected" fail "$d"

    d="$(copy nobun)"; python3 - "$d/.github/workflows/docs.yml" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace("uses: oven-sh/setup-bun@", "uses: example/not-bun@")
open(p, "w").write(s)
PY
    check "a docs/site install with no Setup Bun is rejected" fail "$d"

    d="$(copy npmci)"; printf 'name: x\non: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm ci --prefix docs/site\n' > "$d/.github/workflows/zz-planted.yml"
    check "npm ci --prefix docs/site anywhere is rejected" fail "$d"

    d="$(copy dependabot)"; printf '  - package-ecosystem: "npm"\n    directory: "/docs/site"\n    schedule:\n      interval: "weekly"\n' >> "$d/.github/dependabot.yml"
    check "a Dependabot npm entry for /docs/site is rejected" fail "$d"

    d="$(copy vercelpin)"; sed -i.bak 's/bun x bun@1\.4\.5/bun x bun@1.3.1/' "$d/docs/site/scripts/vercel-install.sh"
    check "a Vercel Bun pin that differs from CI's is rejected" fail "$d"

    d="$(copy renovate)"; python3 - "$d/renovate.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p))
d["packageRules"] = [r for r in d["packageRules"] if r.get("groupName") != "docs-site vitest"]
json.dump(d, open(p, "w"), indent=2)
PY
    check "dropping the docs/site vitest group is rejected" fail "$d"
fi

exit "$FAILED"
