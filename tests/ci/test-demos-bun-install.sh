#!/usr/bin/env bash
# Test: orchestkit-demos installs with Bun from bun.lock, and the update policy it
# had under Dependabot is kept by Renovate (Bun move, step 4).
#
#   1. orchestkit-demos/bun.lock is tracked and its package-lock.json is gone
#   2. demos-validate.yml and release-video.yml each install it with
#      `bun install --frozen-lockfile --ignore-scripts`, after a Setup Bun step
#   2b. no step in any workflow or composite action runs npm ci or npm install
#      in that tree, whether by working-directory, cd or --prefix
#   3. dependabot.yml has no npm entry for it
#   4. renovate.json keeps the holds (typescript major; react, react-dom and zod
#      major and minor) and the remotion and vitest groups
#
# The second half breaks one rule at a time in a copy and requires a rejection.
# REPO_ROOT_UNDER_TEST points the whole test at another checkout.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT_UNDER_TEST:-$(cd "$SCRIPT_DIR/../.." && pwd)}"

FILES=(
    .github/workflows/demos-validate.yml
    .github/workflows/release-video.yml
    .github/dependabot.yml
    renovate.json
)

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-demos-bun.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/check.py" <<'PY'
import glob, json, os, re, shlex, sys, yaml

root = sys.argv[1]
bad = []
def read(p):
    with open(os.path.join(root, p), encoding="utf-8") as f:
        return f.read()

if not os.path.exists(os.path.join(root, "orchestkit-demos/bun.lock")):
    bad.append("orchestkit-demos/bun.lock is missing")
if os.path.exists(os.path.join(root, "orchestkit-demos/package-lock.json")):
    bad.append("orchestkit-demos/package-lock.json is still there")

for name in ("demos-validate.yml", "release-video.yml"):
    doc = yaml.safe_load(read(".github/workflows/" + name))
    installs = 0
    for job_id, job in doc["jobs"].items():
        bun_ready = False
        for step in job.get("steps", []):
            if str(step.get("uses", "")).startswith("oven-sh/setup-bun@"):
                bun_ready = True
            if step.get("working-directory") != "orchestkit-demos":
                continue
            run = str(step.get("run", ""))
            if "bun install" in run:
                installs += 1
                if "--frozen-lockfile" not in run or "--ignore-scripts" not in run:
                    bad.append(f"{name}: bun install without --frozen-lockfile --ignore-scripts")
                if not bun_ready:
                    bad.append(f"{name}: bun install before Setup Bun")
    if installs != 1:
        bad.append(f"{name}: expected one bun install in orchestkit-demos, found {installs}")

# Every workflow and composite action, not only the two that install the tree today.
def commands(run):
    # Keep quoted arguments together. A subshell restores its parent's cwd.
    for line in run.replace("\\\n", "").splitlines():
        lexer = shlex.shlex(line, posix=True, punctuation_chars=";&|()")
        lexer.whitespace_split = True
        words = []
        for token in lexer:
            if re.fullmatch(r"[;&|()]+", token):
                if words:
                    yield words
                    words = []
                for char in token:
                    if char in "()":
                        yield [char]
            else:
                words.append(token)
        if words:
            yield words

def installs_demos(run, where):
    cwd = os.path.normpath(where)
    stack = []
    for words in commands(run):
        if words[0] == "(":
            stack.append(cwd)
        elif words[0] == ")" and stack:
            cwd = stack.pop()
        elif words[0] == "cd" and len(words) > 1:
            cwd = os.path.normpath(os.path.join(cwd, words[-1]))
        else:
            while words and (re.match(r"^\w+=", words[0]) or words[0] in ("env", "command", "sudo")):
                words.pop(0)
            if not words or os.path.basename(words[0]) != "npm":
                continue
            prefix, subcommand = "", None
            args = iter(words[1:])
            for arg in args:
                if arg in ("--prefix", "-C"):
                    prefix = next(args, "")
                elif arg.startswith("--prefix="):
                    prefix = arg.split("=", 1)[1]
                elif not arg.startswith("-") and subcommand is None:
                    subcommand = arg
            target = os.path.normpath(os.path.join(cwd, prefix))
            if subcommand in ("ci", "install", "i") and os.path.basename(target) == "orchestkit-demos":
                return True
    return False

def default_dir(node):
    return str(((node.get("defaults") or {}).get("run") or {}).get("working-directory", ""))
paths = glob.glob(os.path.join(root, ".github/workflows/*.y*ml")) + glob.glob(os.path.join(root, ".github/actions/*/action.y*ml"))
for path in sorted(paths):
    rel = os.path.relpath(path, root)
    doc = yaml.safe_load(read(rel)) or {}
    jobs = list((doc.get("jobs") or {}).items()) or [("composite", doc.get("runs") or {})]
    for job_id, job in jobs:
        for step in job.get("steps") or []:
            run = str(step.get("run", ""))
            if "npm" not in run:
                continue
            where = str(step.get("working-directory") or default_dir(job) or default_dir(doc))
            if "orchestkit-demos" not in where and "orchestkit-demos" not in run:
                continue
            if installs_demos(run, where):
                bad.append(f"{rel}: {job_id} runs npm ci or install in orchestkit-demos")

deps = yaml.safe_load(read(".github/dependabot.yml"))
for u in deps["updates"]:
    dirs = [u.get("directory")] + list(u.get("directories") or [])
    if u["package-ecosystem"] == "npm" and "/orchestkit-demos" in dirs:
        bad.append("dependabot.yml still has an npm entry for /orchestkit-demos")

rules = [r for r in json.loads(read("renovate.json")).get("packageRules", [])
         if "orchestkit-demos/**" in r.get("matchFileNames", [])]
def held(pkg, kind):
    return any(r.get("enabled") is False and pkg in r.get("matchPackageNames", [])
               and kind in r.get("matchUpdateTypes", []) for r in rules)
for pkg, kinds in (("typescript", ("major",)), ("react", ("major", "minor")),
                   ("react-dom", ("major", "minor")), ("zod", ("major", "minor"))):
    for kind in kinds:
        if not held(pkg, kind):
            bad.append(f"renovate.json no longer holds {pkg} {kind} updates")
for group, pkgs in (("remotion", ["remotion", "@remotion/**"]), ("vitest", ["vitest", "@vitest/**"])):
    if not any(r.get("groupName") == group and r.get("matchPackageNames") == pkgs for r in rules):
        bad.append(f"renovate.json lost the {group} group")

for line in bad:
    print("  FAIL: " + line)
sys.exit(1 if bad else 0)
PY

echo "=== orchestkit-demos Bun install test ==="
echo "root under test: $REPO_ROOT"
failed=0
if python3 "$TMP/check.py" "$REPO_ROOT"; then
    echo "  PASS: the demos tree installs with bun and keeps its update holds"
else
    failed=1
fi

# copy_root <dest>: the files the check reads, plus the lock's presence.
copy_root() {
    local dest="$1" f
    mkdir -p "$dest/.github"
    cp -R "$REPO_ROOT/.github/workflows" "$dest/.github/"
    [[ -d "$REPO_ROOT/.github/actions" ]] && cp -R "$REPO_ROOT/.github/actions" "$dest/.github/"
    for f in "${FILES[@]}" orchestkit-demos/bun.lock; do
        mkdir -p "$dest/$(dirname "$f")"
        cp "$REPO_ROOT/$f" "$dest/$f"
    done
}

# mutant <name> <file> <python expression over s that returns the broken text>
mutant() {
    local name="$1" file="$2" expr="$3" dir="$TMP/m"
    rm -rf "$dir"
    copy_root "$dir"
    python3 - "$dir/$file" "$expr" <<'PY'
import sys
path, expr = sys.argv[1], sys.argv[2]
s = open(path, encoding="utf-8").read()
out = eval(expr)
assert out != s, "mutant changed nothing"
open(path, "w", encoding="utf-8").write(out)
PY
    if python3 "$TMP/check.py" "$dir" > /dev/null 2>&1; then
        echo "  FAIL: mutant accepted: $name"
        failed=1
    else
        echo "  PASS: mutant rejected: $name"
    fi
}

if [ "$failed" -eq 0 ]; then
    copy_root "$TMP/valid"
    cat >> "$TMP/valid/.github/workflows/docs.yml" <<'YAML'

  extra:
    runs-on: ubuntu-latest
    steps:
      - run: |
          npm ci
          cd orchestkit-demos && bun install --frozen-lockfile
      - working-directory: orchestkit-demos
        run: |
          npm ci --prefix ..
          cd .. && npm install
          echo "cd orchestkit-demos && npm ci"
YAML
    if python3 "$TMP/check.py" "$TMP/valid"; then
        echo "  PASS: root npm installs can share a step with demos commands"
    else
        failed=1
    fi
    mutant "npm after cd" .github/workflows/docs.yml \
        's + "\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cd ./orchestkit-demos && npm install\n"'
    mutant "prefix before npm subcommand" .github/workflows/docs.yml \
        's + "\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm --prefix=orchestkit-demos ci\n"'
    mutant "npm after returning from a subshell" .github/workflows/docs.yml \
        's + "\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - working-directory: orchestkit-demos\n        run: (cd .. && npm ci) && npm i\n"'
    mutant "npm ci back in the release job" .github/workflows/release-video.yml \
        's.replace("bun install --frozen-lockfile --ignore-scripts", "npm ci")'
    mutant "npm ci for the demos in another workflow" .github/workflows/docs.yml \
        's + "\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm ci --prefix orchestkit-demos\n"'
    mutant "unfrozen install in validate" .github/workflows/demos-validate.yml \
        's.replace(" --frozen-lockfile", "")'
    mutant "no Setup Bun in validate" .github/workflows/demos-validate.yml \
        's.replace("oven-sh/setup-bun@", "actions/cache@")'
    mutant "dependabot entry restored" .github/dependabot.yml \
        's + "\n  - package-ecosystem: \"npm\"\n    directory: \"/orchestkit-demos\"\n"'
    mutant "typescript hold dropped" renovate.json 's.replace("\"typescript\"", "\"other\"")'
    mutant "zod hold dropped" renovate.json 's.replace("\"zod\"", "\"other\"")'
    mutant "remotion group dropped" renovate.json 's.replace("\"groupName\": \"remotion\"", "\"groupName\": \"all\"")'
fi

[ "$failed" -eq 0 ]
