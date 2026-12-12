#!/usr/bin/env bash
# Gate: tests/manifests/test-version-consistency.mjs
# Pass condition: failed === 0. Every json extra-file is compared, at its own
#   jsonpath, with package.json .version; an absent version on both sides must
#   not read as agreement.
# Derives ROOT from import.meta.url, ignores CLAUDE_PROJECT_DIR.
# control: the real config and the files it stamps                  -> 0
# fault:   version key absent from package.json and a stamped file  -> expect non-zero
# fault2:  version bumped only in package.json                      -> expect non-zero
# fault3:  extra-files emptied                                      -> expect non-zero
# fault4:  a jsonpath that matches nothing                          -> expect non-zero
# fault5:  a package-lock.json extra-file comes back                -> expect non-zero
# fault6:  bun.lock records a root version                          -> expect non-zero
set -uo pipefail

REPO="${REPO:?set by the fault-arms runner}"
H="${H:?set by the fault-arms runner}"
SLUG="version-consistency"
F="$H/fixtures/$SLUG"
GATE="tests/manifests/test-version-consistency.mjs"
CFG=".release-please-config.json"

fresh() {
  local p
  rm -rf "$F"
  mkdir -p "$F/tests/manifests"
  cp "$REPO/$GATE" "$F/$GATE"
  cp "$REPO/package.json" "$REPO/bun.lock" "$REPO/$CFG" "$F/"
  jq -r '.packages["."]["extra-files"][] | select(.type == "json") | .path' "$REPO/$CFG" | sort -u | while IFS= read -r p; do
    mkdir -p "$F/$(dirname "$p")"
    [[ -f "$REPO/$p" ]] && cp "$REPO/$p" "$F/$p"
  done
}
# save FILE: stdin becomes FILE (jq programs stay literal at each call).
save() { cat > "$F/e.tmp" && mv "$F/e.tmp" "$F/$1"; }
# run LABEL: the gate's exit status
run() { echo "--- $1 ---" >&2; ( cd "$F" && node "$F/$GATE" ) >&2; echo $?; }

fresh
control_rc=$(run "control arm (every stamped file agrees)")

fresh
jq 'del(.version)' "$F/package.json" | save package.json; jq 'del(.version)' "$F/manifests/ork.json" | save manifests/ork.json
fault_rc=$(run "fault arm (version key absent on both sides)")

fresh
jq '.version = "99.0.0"' "$F/package.json" | save package.json
fault2_rc=$(run "fault2 arm (only package.json bumped)")

fresh
jq '.packages["."]["extra-files"] = []' "$F/$CFG" | save "$CFG"
fault3_rc=$(run "fault3 arm (extra-files emptied)")

fresh
jq '(.packages["."]["extra-files"][] | select(.path == "manifests/ork.json") | .jsonpath) = "$.nope"' "$F/$CFG" | save "$CFG"
fault4_rc=$(run "fault4 arm (a jsonpath that matches nothing)")

fresh
jq '{name, version}' "$F/package.json" > "$F/package-lock.json"
jq '.packages["."]["extra-files"] += [{"type": "json", "path": "package-lock.json", "jsonpath": "$.version"}]' "$F/$CFG" | save "$CFG"
fault5_rc=$(run "fault5 arm (a lockfile extra-file)")

fresh
sed -i.bak 's/^      "name": "orchestkit",$/      "name": "orchestkit", "version": "1.0.0",/' "$F/bun.lock"
fault6_rc=$(run "fault6 arm (bun.lock records a root version)")

printf 'RESULT gate=%s control=%s fault=%s fault2=%s fault3=%s fault4=%s fault5=%s fault6=%s\n' \
  "$SLUG" "$control_rc" "$fault_rc" "$fault2_rc" "$fault3_rc" "$fault4_rc" "$fault5_rc" "$fault6_rc"
