#!/usr/bin/env bash
# Test: every extra-files path in .release-please-config.json must match a line
# of scripts/ci/rp-diff-gate-allowlist.txt (#4176), including entries written as
# bare strings (a follow-up reviewer found they were skipped silently).
#
# Why (the #4173 class): the extra-files list is what puts version-stamped files
# on the release branch, and the release diff gate recognises a release PR only
# when every changed path is on its allowlist. One extra-files entry the list
# does not cover makes every release PR look like an ordinary one. Until 13.0.0
# this test read the ALLOWED regex of the bundle rebuild step in
# release-please.yml, which left with the hook bundles.
#
# The check is live on both ends: paths are parsed from the config JSON and the
# patterns are read from the shipped list with grep -E, the engine the gate uses.

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CONFIG="$REPO_ROOT/.release-please-config.json"
LIST="$REPO_ROOT/scripts/ci/rp-diff-gate-allowlist.txt"

echo "=== release extra-files vs the release diff allowlist (#4176) ==="
echo ""

PASS=0; FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

# 1. Parse the unique extra-files paths from the release-please config.
#    python3 is already the JSON engine of this suite (tests/ci/test-no-bare-mktemp.sh).
extract_paths() {
    python3 - "$1" <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1]))
extra = cfg.get("packages", {}).get(".", {}).get("extra-files", [])
paths = set()
for e in extra:
    if isinstance(e, dict) and "path" in e:
        paths.add(e["path"])
    elif isinstance(e, str):
        # release-please also accepts a bare string, spelled as a plain path
        paths.add(e)
for p in sorted(paths):
    print(p)
PY
}
PATHS=""
if ! PATHS="$(extract_paths "$CONFIG")"; then
    echo "  note: python3 could not parse $CONFIG; treating extra-files as empty" >&2
    PATHS=""
fi
# silent: known-noise, grep -c exits 1 on a zero count and the empty-list case is a handled failure below
PATH_COUNT="$(printf '%s\n' "$PATHS" | grep -c .)" || true
if [[ -n "$PATHS" && "$PATH_COUNT" -gt 0 ]]; then
    ok "extra-files list non-empty: $PATH_COUNT unique paths in .release-please-config.json"
else
    bad ".release-please-config.json packages['.'].extra-files parsed to an empty path list; nothing can be checked"
fi

# 2. One pattern from the list, blank lines and comments dropped (an empty
#    pattern would match everything).
ALLOWED="$(awk 'NF && $1 !~ /^#/ { printf "%s%s", sep, $0; sep = "|" }' "$LIST")"
if [[ -n "$ALLOWED" ]]; then
    ok "scripts/ci/rp-diff-gate-allowlist.txt holds patterns"
else
    bad "scripts/ci/rp-diff-gate-allowlist.txt holds no pattern; nothing can be checked"
fi

# 3. It compiles with grep -E. grep exits 2 on a compile error; 0 and 1 mean it compiled.
COMPILE_RC=0
if [[ -n "$ALLOWED" ]]; then
    grep -E -- "$ALLOWED" >/dev/null 2>&1 <<< x || COMPILE_RC=$?
fi
if [[ -n "$ALLOWED" && $COMPILE_RC -le 1 ]]; then
    ok "the allowlist compiles as POSIX ERE under grep -E (rc=$COMPILE_RC)"
else
    bad "the allowlist did not compile under grep -E (rc=$COMPILE_RC)"
fi
if [[ -n "$ALLOWED" ]] && grep -qE -- "$ALLOWED" <<< "src/skills/commit/SKILL.md"; then
    bad "control: the allowlist matches a skill source, so a match below proves nothing"
else
    ok "control: a skill source is not on the allowlist"
fi

# 4. Every extra-files path must match. The failure names the missing path and
#    both files, so the fix site is in the message.
if [[ -n "$PATHS" && -n "$ALLOWED" ]]; then
    while IFS= read -r p; do
        [[ -z "$p" ]] && continue
        if grep -qE -- "$ALLOWED" <<< "$p"; then
            ok "extra-files path is on the allowlist: $p"
        else
            bad "extra-files path '$p' (.release-please-config.json) is not on scripts/ci/rp-diff-gate-allowlist.txt; every release PR would run as an ordinary one"
        fi
    done <<< "$PATHS"
fi

# 5. A bare-string entry must be checked like the rest (#4176 follow-up).
#    The shipped config currently has no bare strings, so prove the
#    extraction with a scratch config holding one object and one bare
#    string, both on the allowlist: both must be parsed and matched.
SCRATCH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ork-efa.XXXXXX")"
trap 'rm -rf "$SCRATCH_DIR"' EXIT
cat > "$SCRATCH_DIR/cfg.json" <<'EOF'
{
  "packages": {
    ".": {
      "extra-files": [
        {"type": "generic", "path": "CLAUDE.md"},
        "README.md"
      ]
    }
  }
}
EOF
SCRATCH_PATHS="$(extract_paths "$SCRATCH_DIR/cfg.json")"
if [[ "$SCRATCH_PATHS" == *"CLAUDE.md"* ]] && [[ "$SCRATCH_PATHS" == *"README.md"* ]]; then
    ok "bare-string extra-files entry parsed as a path"
else
    bad "bare-string entry missing from extraction, got: $(printf '%s' "$SCRATCH_PATHS" | tr '\n' ' ')"
fi
SCRATCH_MATCHED=1
while IFS= read -r p; do
    [[ -z "$p" ]] && continue
    if ! grep -qE -- "$ALLOWED" <<< "$p"; then
        SCRATCH_MATCHED=0
    fi
done < <(printf '%s\n' "$SCRATCH_PATHS")
if [[ -n "$ALLOWED" ]] && [ "$SCRATCH_MATCHED" -eq 1 ]; then
    ok "bare-string path matched against the allowlist like object entries"
else
    bad "scratch config path did not match the allowlist (extraction or engine broken)"
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]