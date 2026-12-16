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
#   7. vercel-install.sh runs the host Bun when it is the pin, never `bun x`, and
#      every Linux failure prints its reason (stub bun and npm on PATH; the
#      v12.0.0 release build died with a bare "exit 1" through `bun x`)
#   8. docs/site/package.json and docs/site/bun.lock agree on every declared
#      range and override. Renovate cannot write that lock (its artifact step
#      gets a 401 from the private registry, #5804), and the CI installer falls
#      back to a non-frozen stub install on that same 401, so nothing else
#      stops a manifest-only bump from landing with a stale lock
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
vercel = read("docs/site/scripts/vercel-install.sh")
m = re.search(r'^pin=([0-9.]+)$', vercel, re.M)
if not m:
    bad.append("vercel-install.sh does not pin a Bun release with pin=<version>")
elif ci_pins != {m.group(1)}:
    bad.append(f"vercel-install.sh pins bun@{m.group(1)}, docs.yml Setup Bun pins {sorted(ci_pins)}")
# bun x hid the v12.0.0 release failure (the pinned Bun exited 1 with no output).
if re.search(r"\bbun\s+x\b|\bbunx\b", "\n".join(l for l in vercel.splitlines() if not l.lstrip().startswith("#"))):
    bad.append("vercel-install.sh runs the pinned Bun through bun x, which hides its failures")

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

# 8. The manifest and the lock agree. Bun records each workspace's declared ranges and the
# overrides in bun.lock, so a stale lock shows as a difference here without a registry call.
def lock_json(text):
    # Keep quoted strings intact. Let json.loads validate the remaining tokens.
    token = re.compile(r'"(?:[^"\\]|\\.)*"|//[^\r\n]*|/\*[\s\S]*?\*/|[ \t\r\n]+|[\w.+-]+|.')
    tokens = []
    for match in token.finditer(text):
        value = match.group()
        if value.startswith(("//", "/*")) or value[0] in " \t\r\n":
            continue
        if value in ("}", "]") and len(tokens) >= 2 and tokens[-1] == ",":
            if tokens[-2] not in ("{", "[", ":", ","):
                tokens.pop()
        tokens.append(value)
    return json.loads(" ".join(tokens))

def normalize_override(value):
    if isinstance(value, dict):
        if value.keys() == {"."}:
            return normalize_override(value["."])
        return {key: normalize_override(child) for key, child in value.items()}
    return value

if os.path.exists(os.path.join(root, "docs/site/package.json")) and os.path.exists(os.path.join(root, "docs/site/bun.lock")):
    pkg = json.loads(read("docs/site/package.json"))
    lock = lock_json(read("docs/site/bun.lock"))
    ws = lock.get("workspaces", {}).get("", {})
    for section in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
        want, have = pkg.get(section, {}), ws.get(section, {})
        for name in sorted(set(want) | set(have)):
            if want.get(name) != have.get(name):
                bad.append(f"docs/site/bun.lock is out of step with package.json: {section} {name} is {want.get(name)!r} in package.json and {have.get(name)!r} in the lock (run bun install in docs/site with the registry token and commit the lock)")
    want_o, have_o = pkg.get("overrides", {}), lock.get("overrides", {})
    for name in sorted(set(want_o) | set(have_o)):
        if name not in want_o or name not in have_o or normalize_override(want_o[name]) != normalize_override(have_o[name]):
            bad.append(f"docs/site/bun.lock is out of step with package.json: override {name} is {want_o.get(name)!r} in package.json and {have_o.get(name)!r} in the lock")

for b in bad:
    print("  -", b)
sys.exit(1 if bad else 0)
PY

FAILED=0
check() {  # <label> <want: pass|fail> <root> [expected diagnostic]
    if python3 "$TMP/check.py" "$3" > "$TMP/out" 2>&1; then got=pass; else got=fail; fi
    if [[ "$got" == "$2" ]] && { [[ -z "${4:-}" ]] || grep -Fq -- "$4" "$TMP/out"; }; then
        echo "  PASS: $1"
    else
        echo "  FAIL: $1 (wanted $2 ${4:-}, got $got)"
        cat "$TMP/out"
        FAILED=1
    fi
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
    [[ -f "$REPO_ROOT/docs/site/bun.lock" ]] && cp "$REPO_ROOT/docs/site/bun.lock" "$REPO_ROOT/docs/site/package.json" "$d/docs/site/"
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

    d="$(copy vercelpin)"; sed -i.bak 's/^pin=1\.4\.5$/pin=1.3.1/' "$d/docs/site/scripts/vercel-install.sh"
    check "a Vercel Bun pin that differs from CI's is rejected" fail "$d"

    d="$(copy bunx)"; sed -i.bak 's/^  export ORK_BUN=bun$/  export ORK_BUN="bun x bun@1.4.5"/' "$d/docs/site/scripts/vercel-install.sh"
    check "a Vercel install back on bun x is rejected" fail "$d"

    d="$(copy jsonc)"
    cat > "$d/docs/site/package.json" <<'JSON'
{"overrides":{"fixture":{"." : ",]///*", "child":"1"}, "wrapped":{".":"2"}}}
JSON
    cat > "$d/docs/site/bun.lock" <<'JSONC'
{
  // Comment delimiters and trailing comma patterns can occur inside strings.
  "overrides": {
    "fixture": {".": ",]///*", "child": "1", /* trailing comma */ },
    "wrapped": "2",
  },
}
JSONC
    check "JSONC preserves quoted values and matching nested overrides" pass "$d"

    d="$(copy childselector)"
    printf '%s\n' '{"overrides":{"fixture":"1"}}' > "$d/docs/site/package.json"
    printf '%s\n' '{"overrides":{"fixture":{".":"1","child":"2"}}}' > "$d/docs/site/bun.lock"
    check "a child selector only in the lock is rejected" fail "$d" \
        "out of step with package.json: override fixture is"

    mutate_manifest() {
        python3 - "$1/docs/site/package.json" "$2" "$3" <<'PY'
import json, sys
from pathlib import Path
path = Path(sys.argv[1])
section, name = sys.argv[2:]
manifest = json.loads(path.read_text())
old = manifest[section][name]
manifest[section][name] = "0.0.1" if old == "0.0.0" else "0.0.0"
path.write_text(json.dumps(manifest))
PY
    }
    d="$(copy stalerange)"
    mutate_manifest "$d" dependencies lucide-react
    check "a package.json range the lock does not carry is rejected" fail "$d" \
        "out of step with package.json: dependencies lucide-react is"

    d="$(copy staleoverride)"
    mutate_manifest "$d" overrides terser
    check "a package.json override the lock does not carry is rejected" fail "$d" \
        "out of step with package.json: override terser is"

    d="$(copy renovate)"; python3 - "$d/renovate.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p))
d["packageRules"] = [r for r in d["packageRules"] if r.get("groupName") != "docs-site vitest"]
json.dump(d, open(p, "w"), indent=2)
PY
    check "dropping the docs/site vitest group is rejected" fail "$d"
fi

# --- 7. vercel-install.sh on Linux, with stub bun and npm on PATH -------------
# The stubs replay what Docker measured in amazonlinux:2023 x64 (2026-12-13):
# `bun x bun@1.4.5` there printed bunx's three lines, then the pinned Bun exited
# 1 with no output (the Vercel log), and a skipped `bun` postinstall leaves a
# shebang-less placeholder bin. Each case fails on the `bun x` installer.
PIN="$(sed -n 's/^pin=\([0-9.]*\)$/\1/p' "$REPO_ROOT/docs/site/scripts/vercel-install.sh")"
PIN="${PIN:-1.4.5}"
STUBS="$TMP/stubs"; mkdir -p "$STUBS"
cat > "$STUBS/bun" <<'SH'
#!/usr/bin/env bash
# Host bun. STUB_HOST_VERSION is its version; `bun x` behaves like the Vercel
# build: three bunx lines, then exit 1 with nothing from the pinned Bun.
case "${1:-}" in
  --version) echo "${STUB_HOST_VERSION}" ;;
  x) echo "Resolving dependencies"; echo "Resolved, downloaded and extracted [29]"; echo "Saved lockfile"; exit 1 ;;
  install) [[ "${STUB_INSTALL:-ok}" == ok ]] && { echo "bun install v${STUB_HOST_VERSION}"; exit 0; }; exit 1 ;;
  *) exit 0 ;;
esac
SH
cat > "$STUBS/npm" <<'SH'
#!/usr/bin/env bash
# npm install bun@<pin>: STUB_NPM_BIN picks the bin it leaves behind.
mkdir -p node_modules/.bin
case "${STUB_NPM_BIN:-good}" in
  placeholder)  # what a skipped postinstall leaves: no shebang, exit 1
    printf 'echo "Error: Bun'"'"'s postinstall script was not run." >&2\nexit 1\n' > node_modules/.bin/bun ;;
  wrong) printf '#!/usr/bin/env bash\necho 1.0.0\n' > node_modules/.bin/bun ;;
  good) printf '#!/usr/bin/env bash\n[[ "$1" == --version ]] && { echo %s; exit 0; }\necho "bun install v%s"\n' "$STUB_PIN" "$STUB_PIN" > node_modules/.bin/bun ;;
esac
chmod +x node_modules/.bin/bun
SH
chmod +x "$STUBS/bun" "$STUBS/npm"

# run_case <label> <want-exit: 0|nonzero> <want-text or ""> <env assignments...>
run_case() {
    local label=$1 want=$2 text=$3; shift 3
    local d="$TMP/case-$label"; mkdir -p "$d/docs/site/scripts"
    cp "$REPO_ROOT"/docs/site/scripts/{vercel-install.sh,install-deps.sh} "$d/docs/site/scripts/"
    printf '{}\n' > "$d/docs/site/package.json"; printf '{}\n' > "$d/docs/site/bun.lock"
    local rc=0
    env PATH="$STUBS:$PATH" STUB_PIN="$PIN" VERCEL_ENV=production "$@" \
        bash "$d/docs/site/scripts/vercel-install.sh" > "$d/out" 2>&1 || rc=$?
    local ok=1
    if [[ $want == 0 && $rc -ne 0 ]] || [[ $want != 0 && $rc -eq 0 ]]; then ok=0; fi
    if [[ -n "$text" ]] && ! grep -qF -- "$text" "$d/out"; then ok=0; fi
    if [[ $ok == 1 ]]; then echo "  PASS: $label"; else
        echo "  FAIL: $label (exit $rc, wanted $want, text '$text')"; sed 's/^/    | /' "$d/out"; FAILED=1; fi
}

echo "=== vercel-install.sh on Linux (stub bun and npm) ==="
run_case host-is-pin 0 "installing with Bun $PIN (bun)" STUB_HOST_VERSION="$PIN"
run_case silent-install nonzero "printed nothing before exiting 1" STUB_HOST_VERSION="$PIN" STUB_INSTALL=fail
run_case host-differs 0 "installing with Bun $PIN (" STUB_HOST_VERSION=1.4.4 STUB_NPM_BIN=good
run_case skipped-postinstall nonzero "postinstall script was not run" STUB_HOST_VERSION=1.4.4 STUB_NPM_BIN=placeholder
run_case wrong-release nonzero "the pin is $PIN" STUB_HOST_VERSION=1.4.4 STUB_NPM_BIN=wrong

exit "$FAILED"
