#!/usr/bin/env bash
# Fixture tests for src/skills/doctor/scripts/check-update-leftovers.sh (#5683)
# Cases: clean tree, dead ORK_ env key, a live ORK_ key kept, old cached
# versions with sizes (current version never listed as removable), the stale
# antipatterns rule file, and a settings file that is not JSON (must say so,
# never report clean).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$ROOT/src/skills/doctor/scripts/check-update-leftovers.sh"
[[ -x "$CHECK" ]] || { echo "FAIL: $CHECK missing or not executable"; exit 1; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-leftovers.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# Keep the process list local to the fixture. Sandboxed runners may deny ps.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/ps" <<'PS'
#!/usr/bin/env bash
[[ "$*" == "-axo command" ]] || exit 2
printf '%s\n' "node $FIXTURE_CACHE/10.24.5/hooks/bundle.mjs"
PS
chmod +x "$TMP/bin/ps"
export PATH="$TMP/bin:$PATH" FIXTURE_CACHE="$TMP/cache"

PASS=0
FAIL=0
ok() { echo "  ✓ $1"; PASS=$((PASS + 1)); }
bad() { echo "  ✗ $1"; FAIL=$((FAIL + 1)); }

# has PATTERN: OUT contains the literal text (case, no pipe, no here-string)
has() { case "$OUT" in *"$1"*) return 0 ;; esac; return 1; }

fresh() {
  rm -rf "$TMP/home" "$TMP/cache"
  mkdir -p "$TMP/home/.claude/rules" "$TMP/cache/11.0.0/hooks"
  printf 'ORK_LIVE_KEY used here\n' > "$TMP/cache/11.0.0/hooks/bundle.mjs"
  printf '{"env":{"ORK_LIVE_KEY":"1","OTHER":"x"}}\n' > "$TMP/home/.claude/settings.json"
}

run() {
  set +e
  OUT=$("$CHECK" --settings "$TMP/home/.claude/settings.json" \
    --cache-dir "$TMP/cache" --current-version 11.0.0 \
    --rules-dir "$TMP/home/.claude/rules")
  RC=$?
  set -e
}

fresh
run
if [[ "$RC" -eq 0 ]] && has 'OK update-leftovers'; then ok "clean tree"; else bad "clean tree rc=$RC out=$OUT"; fi

fresh
printf '{"env":{"ORK_LIVE_KEY":"1","ORK_DISPLAY_LINT":"1"}}\n' > "$TMP/home/.claude/settings.json"
run
if [[ "$RC" -eq 1 ]] && has 'DEAD-ENV ORK_DISPLAY_LINT' && ! has 'DEAD-ENV ORK_LIVE_KEY'; then
  ok "dead key flagged, live key kept"; else bad "dead key rc=$RC out=$OUT"; fi

fresh
mkdir -p "$TMP/cache/10.24.5/hooks"
head -c 20480 /dev/zero > "$TMP/cache/10.24.5/hooks/big.bin"
run
if [[ "$RC" -eq 1 ]] && has 'OLD-VERSION 10.24.5 ' && ! has 'OLD-VERSION 11.0.0'; then
  ok "old version listed with size, current not listed"; else bad "old version rc=$RC out=$OUT"; fi

if has 'KB HELD by a running process'; then
  ok "a process using the cached version holds it"
else
  bad "missing held marker: $OUT"
fi

fresh
printf 'x\n' > "$TMP/home/.claude/rules/antipatterns.md"
run
if [[ "$RC" -eq 1 ]] && has 'STALE-RULE ' && has 'antipatterns.md'; then ok "stale rule file flagged"; else bad "stale rule rc=$RC out=$OUT"; fi

fresh
printf 'not json{' > "$TMP/home/.claude/settings.json"
run
if [[ "$RC" -eq 2 ]] && has 'UNOBSERVABLE'; then ok "bad settings is UNOBSERVABLE, never clean"; else bad "bad settings rc=$RC out=$OUT"; fi

echo "passed=$PASS failed=$FAIL"
[[ "$FAIL" -eq 0 ]]
