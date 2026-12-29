#!/usr/bin/env bash
# Fixture tests for src/skills/doctor/scripts/check-plugin-scopes.cjs
# (#5955, #5956). Every case runs in a throwaway HOME; the real ~/.claude is
# never read.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="${CHECK_PLUGIN_SCOPES:-$ROOT/src/skills/doctor/scripts/check-plugin-scopes.cjs}"
[[ -f "$CHECK" ]] || { echo "FAIL: $CHECK missing"; exit 1; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-scopes.XXXXXX")" || exit 1
TMP="$(cd "$TMP" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { echo "  ✓ $1"; PASS=$((PASS + 1)); }
bad() { echo "  ✗ $1"; FAIL=$((FAIL + 1)); }

# has PATTERN: OUT contains the literal text (no pipe, no here-string)
has() { case "$OUT" in *"$1"*) return 0 ;; esac; return 1; }

# expect NAME RC [+text | -text]...
expect() {
  local name="$1" rc="$2" want good=1
  shift 2
  [[ "$RC" -eq "$rc" ]] || good=0
  for want in "$@"; do
    case "$want" in
      +*) has "${want:1}" || good=0 ;;
      -*) if has "${want:1}"; then good=0; fi ;;
    esac
  done
  if [[ "$good" -eq 1 ]]; then ok "$name"; else bad "$name rc=$RC out=$OUT"; fi
}

CFG="$TMP/home/.claude"
PROJ="$TMP/proj"
MANAGED="$TMP/managed.json"

fresh() {
  rm -rf "${TMP:?}/home" "${TMP:?}/proj" "${TMP:?}/wt" "${TMP:?}/other" "${TMP:?}/managed.json"
  mkdir -p "$CFG/plugins" "$PROJ/.claude" "$PROJ/.git" "$PROJ/sub" "$TMP/other"
  settings "$CFG/settings.json" '"ork@orchestkit":true,"hq@mk":true'
}

# settings FILE ENABLED_PLUGINS_BODY [EXTRA_TOP_LEVEL]
settings() {
  printf '{"enabledPlugins":{%s}%s}\n' "$2" "${3:+,$3}" > "$1"
}

ORK_ON='"ork@orchestkit":true'
SECRET='"apiKeyHelper":"sk-fixture-top","env":{"API_TOKEN":"sk-fixture-secret"}'

# records ID SCOPE:VERSION[:FOLDER]... writes installed_plugins.json, in order.
# Further IDs follow an "and".
records() {
  node -e '
    const fs = require("fs"), path = require("path");
    const [cfg, tmp, ...rest] = process.argv.slice(1);
    const plugins = {};
    let id = null;
    for (const a of rest) {
      if (a === "and") { id = null; continue; }
      if (!id) { id = a; plugins[id] = []; continue; }
      const [scope, version, folder] = a.split(":");
      const installPath = path.join(cfg, "plugins", "cache", id.replace("@", "-"), version);
      fs.mkdirSync(path.join(installPath, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(installPath, ".claude-plugin", "plugin.json"), "{}");
      const r = { scope, version, installPath };
      if (folder) r.projectPath = path.join(tmp, folder);
      plugins[id].push(r);
    }
    fs.writeFileSync(path.join(cfg, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins }));
  ' "$CFG" "$TMP" "$@"
}

marketplace() { # autoUpdate value
  printf '{"orchestkit":{"source":{"source":"github","repo":"yonatangross/orchestkit"},"autoUpdate":%s}}\n' "$1" \
    > "$CFG/plugins/known_marketplaces.json"
}

# run [FOLDER] [VAR=VALUE]...
run() {
  local dir="${1:-$PROJ}"
  if [[ $# -gt 0 ]]; then shift; fi
  set +e
  OUT=$(env -i PATH="$PATH" HOME="$TMP/home" "$@" node "$CHECK" --project-dir "$dir" --managed-settings "$MANAGED" 2>&1)
  RC=$?
  set -e
}

echo "plugin scopes (#5955)"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
run
expect "older project copy first: warns and names it" 1 \
  "+installed here as project 12.2.1, user 12.3.0. In this folder: Claude Code selects 12.2.1 (project)" \
  "+Marketplace policy or folder trust can still keep it from loading" \
  "+claude plugin update ork@orchestkit --scope project" \
  "+can be removed with \`claude plugin uninstall\`." \
  "-claude plugin uninstall ork" \
  "-update ork@orchestkit --scope user"

fresh; marketplace false
records ork@orchestkit user:12.3.0 project:12.2.1:proj
run
expect "user record first: the user copy loads, the older project copy gets the command" 1 \
  "+selects 12.3.0 (user)" \
  "+claude plugin update ork@orchestkit --scope project"

fresh; marketplace false
records hq@mk local:1.0.0:proj user:2.0.0
run
expect "any plugin, local scope" 1 "+selects 1.0.0 (local)" \
  "+claude plugin update hq@mk --scope local"

fresh; marketplace false
records ork@orchestkit user:12.4.0 project:12.4.0:proj
run
expect "same version at two scopes: info only" 0 "+INFO plugin-scopes ork@orchestkit" "-WARN" "-claude plugin"

fresh; marketplace false
records ork@orchestkit project:12.2.1:elsewhere user:12.3.0
run
expect "a record for another project does not count" 0 "+OK plugin-scopes" "-WARN"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
run "$PROJ/sub"
expect "git subfolder: the project copy still applies" 1 "+selects 12.2.1 (project)"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt"
printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
run "$TMP/wt"
expect "linked worktree: the main checkout's project copy applies" 1 "+selects 12.2.1 (project)"

run "$TMP/other"
expect "unrelated folder: only the user copy applies" 0 "+OK plugin-scopes"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
settings "$PROJ/.claude/settings.local.json" '"ork@orchestkit":false'
run
expect "disabled plugin: says no copy loads" 1 "+no copy loads, the plugin is disabled by local settings"

fresh; marketplace false
records ork@orchestkit managed:12.0.0 user:12.3.0
run
expect "managed copy: does not guess which loads" 1 "+could not check (a managed copy" "+ask them to update it"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
rm -rf "$CFG/plugins/cache/ork-orchestkit/12.2.1"
run
expect "missing cache folder: does not guess" 1 "+could not check (the project copy's folder is missing"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
mkdir -p "$CFG/plugins/cache/ork-orchestkit/12.3.0/skills/doctor/scripts"
cp "$CHECK" "$CFG/plugins/cache/ork-orchestkit/12.3.0/skills/doctor/scripts/"
CHECK_SRC="$CHECK"
CHECK="$CFG/plugins/cache/ork-orchestkit/12.3.0/skills/doctor/scripts/check-plugin-scopes.cjs"
run
CHECK="$CHECK_SRC"
expect "session still on another copy: says so" 1 "+selects 12.2.1 (project)" "+this session runs 12.3.0 (user)"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
settings "$CFG/settings.json" '"hq@mk":true'
run
expect "no enablement entry: no copy loads" 1 "+no copy loads, no settings level enables" "-selects"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
printf '{"enabledPlugins":' > "$PROJ/.claude/settings.local.json"
run
expect "broken local settings, two copies: could not check, no copy named" 1 \
  "+could not check (the local settings could not be resolved)" "-selects" "-claude plugin uninstall ork"

fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
settings "$PROJ/.claude/settings.json" '"ork@orchestkit":false'
settings "$PROJ/.claude/settings.local.json" "$ORK_ON"
run
expect "local enablement wins over project" 1 "+selects 12.2.1 (project)"
settings "$MANAGED" '"ork@orchestkit":false'
run
expect "managed enablement wins over local" 1 "+disabled by managed settings"

mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt/.claude"
printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
rm "$MANAGED"
settings "$PROJ/.claude/settings.local.json" '"ork@orchestkit":false'
settings "$TMP/wt/.claude/settings.local.json" "$ORK_ON"
run "$TMP/wt"
expect "worktree: the main checkout's local settings win" 1 "+disabled by local settings"
settings "$TMP/wt/.claude/settings.local.json" '"ork@orchestkit":false'
settings "$PROJ/.claude/settings.local.json" '"hq@mk":true'
run "$TMP/wt"
expect "worktree value survives unrelated main keys" 1 "+disabled by local settings"
rm "$PROJ/.claude/settings.local.json"
run "$TMP/wt"
expect "worktree file alone counts" 1 "+disabled by local settings"
settings "$PROJ/.claude/settings.local.json" "$ORK_ON"
run "$TMP/wt"
expect "main overrides the worktree per key" 1 "+selects 12.2.1 (project)"

fresh; marketplace false
records ork@orchestkit user:12.3.0 local:12.2.1:proj
run
expect "older local copy: update names the local scope" 1 \
  "+update ork@orchestkit --scope local" "-update ork@orchestkit --scope user"

for pair in "12.2.1+build.1 12.4.0 project" "12.4.0-rc.1 12.4.0-rc.2 project" "12.4.0-rc.10 12.4.0-rc.9 user" "12.4.0 12.4.0-rc.1 user"; do
  read -r a b older <<< "$pair"
  fresh; marketplace false
  records ork@orchestkit "project:$a:proj" "user:$b"
  run
  other=user; [[ "$older" == user ]] && other=project
  expect "SemVer order $a vs $b: only the $older copy is updated" 1 \
    "+Update the older copy" "+--scope $older" "-update ork@orchestkit --scope $other"
done

for pair in "12.4.0+a 12.4.0+b" "abc123 12.4.0"; do
  read -r a b <<< "$pair"
  fresh; marketplace false
  records ork@orchestkit "project:$a:proj" "user:$b"
  run
  expect "uncertain order $a vs $b: update each copy and say so" 1 \
    "+order is not certain" "+update ork@orchestkit --scope project" \
    "+update ork@orchestkit --scope user" "-claude plugin uninstall ork"
done

echo "editions (#5956)"
fresh; marketplace true
records ork@orchestkit user:12.5.0
run
expect "ork keeps guards through updates" 0 "+ork@orchestkit is installed here (full edition, guards not verified)" "+Not checked: hook files" "-includes guards" "-auto-update" "-13.0.0"
records ork-lite@orchestkit user:12.5.0 and ork@orchestkit project:12.5.0:elsewhere
run
expect "only lite applies here" 0 "+ork-lite@orchestkit is installed here (no built-in guards)" "-WARN"
records ork-lite@orchestkit user:12.5.0 and ork@orchestkit project:12.5.0:proj
settings "$CFG/settings.json" '"ork@orchestkit":false,"ork-lite@orchestkit":true'
run
expect "disabled the old edition" 0 "+INFO editions: ork@orchestkit is installed here (guards off)" "+INFO editions: ork-lite" "-WARN"
settings "$CFG/settings.json" '"ork@orchestkit":true,"ork-lite@orchestkit":true'
run
expect "both editions" 1 "+WARN editions: ork and ork-lite are installed here" "+may leave out the ork guards"
fresh
records ork@orchestkit user:12.5.0
settings "$CFG/settings.json" '"ork@orchestkit":false'
run
expect "disabled ork" 0 "+guards off" "-includes guards"
settings "$CFG/settings.json" "$ORK_ON" '"disableAllHooks":true'
run
expect "hooks disabled" 0 "+guards off" "-includes guards"
settings "$CFG/settings.json" '"ork-alpha@orchestkit":true,"ork-lite@orchestkit":true'
records ork-alpha@orchestkit user:12.5.0 and ork-lite@orchestkit user:12.5.0
run
expect "alpha shares the name" 1 "+WARN editions: ork-alpha and ork-lite" "+ork-alpha@orchestkit is installed here (full edition, guards not verified)" "+may leave out the ork guards"
settings "$CFG/settings.json" '"ork-alpha@orchestkit":true,"ork@orchestkit":true'
records ork-alpha@orchestkit user:12.5.0 and ork@orchestkit user:12.5.0
run
expect "two full editions" 1 "+WARN editions:" "-may leave out the ork guards"
settings "$CFG/settings.json" '"ork@orchestkit":true,"ork-alpha@orchestkit":null'
run
expect "unresolved second edition" 1 "+WARN editions:" "+guard settings unknown"
fresh
records ork@orchestkit user:12.5.0
settings "$MANAGED" "" '"allowManagedHooksOnly":true'
run
expect "managed hooks only: could not check" 2 "+guard settings unknown" "+UNOBSERVABLE editions: the managed hook policy" "-includes guards"
for f in "$MANAGED" "$CFG/settings.json" "$PROJ/.claude/settings.json" "$PROJ/.claude/settings.local.json"; do
  fresh
  records ork@orchestkit user:12.5.0
  settings "$f" "$ORK_ON" '"disableAllHooks":true'
  run
  expect "winning disableAllHooks in $f" 0 "+guards off" "-includes guards"
done
for lower in true '"yes"' broken; do
  fresh
  records ork@orchestkit user:12.5.0
  settings "$CFG/settings.json" "$ORK_ON" "\"disableAllHooks\":$lower"
  if [[ "$lower" == broken ]]; then printf '{' > "$CFG/settings.json"; fi
  settings "$PROJ/.claude/settings.json" "$ORK_ON" '"disableAllHooks":false'
  run
  expect "lower $lower below false" 2 "+guard settings unknown" "+UNOBSERVABLE editions:" "-includes guards"
  settings "$MANAGED" "" '"disableAllHooks":true'
  run
  expect "winning true above $lower" 0 "+guards off" "-includes guards"
done
fresh
records ork@orchestkit user:12.5.0
settings "$MANAGED" "" '"disableAllHooks":"yes"'
run
expect "invalid managed disableAllHooks" 2 "+guard settings unknown" "+UNOBSERVABLE editions:"
fresh
records ork@orchestkit user:12.5.0
cache="$CFG/plugins/cache/ork-orchestkit/12.5.0"
rm "$cache/.claude-plugin/plugin.json"
run
expect "no manifest" 2 "+copy could not be checked" "-includes guards"
rmdir "$cache/.claude-plugin" "$cache"
run
expect "single cache missing" 2 "+copy could not be checked" "-includes guards"
printf x > "$cache"
run
expect "single cache is a file" 2 "+copy could not be checked" "-includes guards"
fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
cache="$CFG/plugins/cache/ork-orchestkit/12.2.1"
mv "$cache" "$cache.saved"
printf x > "$cache"
run
expect "selected copy path is a file" 1 "+could not check (the project copy" "-selects" "-includes guards"
# A readable manifest proves the copy, never that a guard can run.
fresh
records ork@orchestkit user:12.5.0
printf '{"name":"ork","version":"12.5.0"}' > "$CFG/plugins/cache/ork-orchestkit/12.5.0/.claude-plugin/plugin.json"
run
expect "full manifest without hooks makes no guard claim" 0 "+guards not verified" "+Not checked: hook files" "-includes guards"
for policy in '"strictKnownMarketplaces":[]' '"blockedMarketplaces":[{"source":"github","repo":"yonatangross/orchestkit"}]'; do
  fresh
  records ork@orchestkit user:12.5.0
  settings "$MANAGED" "" "$policy"
  run
  expect "marketplace policy ${policy%%:*} makes no guard claim" 0 "+guards not verified" "+marketplace policy" "-includes guards"
done
echo "fail closed and no secrets"

fresh; marketplace true
run
expect "no plugin records: could not check, never OK" 2 "+UNOBSERVABLE plugin records are missing" "-OK "

printf '{"version":2,' > "$CFG/plugins/installed_plugins.json"
run
expect "broken plugin records" 2 "+UNOBSERVABLE plugin records are not readable" "-OK "

fresh
records ork@orchestkit user:12.4.0
run
expect "marketplace data unnecessary" 0 "+ork@orchestkit is installed"

fresh; marketplace false
records ork@orchestkit user:12.4.0
printf '{"env":{"API_TOKEN":"sk-fixture-secret"},' > "$CFG/settings.json"
run
expect "broken settings: could not check, content not echoed" 2 \
  "+the user settings could not be resolved" "-sk-fixture-secret"

fresh; marketplace true
records ork@orchestkit user:12.4.0
printf '{"env":{"API_TOKEN":"sk-fixture-secret"}}\n' > "$CFG/settings.json"
run
expect "settings values are never printed" 0 "-sk-fixture-secret" "-API_TOKEN"

fresh; marketplace false
# shellcheck disable=SC2016 # the hostile id must stay literal
records 'x$(id)@mk' user:1.0.0
run
expect "an id that is not a plain name is not echoed" 2 "+unexpected shape" '-x$(id)'

fresh; marketplace false; records ork@orchestkit user:12.4.0
mkdir -p "$PROJ/sub/deeper"; records ork@orchestkit project:12.2.1:proj/sub user:12.3.0; run "$PROJ/sub/deeper"
expect "a record for a parent folder inside the repo is unclear" 2 "+UNOBSERVABLE" "-OK plugin-scopes"
fresh; marketplace false; records ork@orchestkit user:12.4.0
node -e 'const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f));d.version=3;fs.writeFileSync(f,JSON.stringify(d))' "$CFG/plugins/installed_plugins.json"; run
expect "an unknown records format" 2 "+UNOBSERVABLE" "-OK "

fresh; marketplace true
records ork@orchestkit project:12.2.1:proj user:12.3.0
for f in "$CFG/settings.json" "$PROJ/.claude/settings.json" "$PROJ/.claude/settings.local.json" "$MANAGED"; do
  settings "$f" "$ORK_ON" "$SECRET"
done
run
expect "no settings content from any level is printed" 1 "-sk-fixture" "-API_TOKEN" "-apiKeyHelper"
# Every line is a finding or its indented detail, so a stray dump shows up.
STRAY="$(printf '%s\n' "$OUT" | grep -vE '^(WARN|INFO|OK|UNOBSERVABLE) |^  ' || true)"
if [[ -z "$STRAY" ]]; then ok "only finding lines are printed"; else bad "stray output: $STRAY"; fi

# Read only: the config dir is unchanged by a run.
fresh; marketplace true
records ork@orchestkit project:12.2.1:proj user:12.3.0
BEFORE="$(find "$CFG" "$PROJ" -type f -exec shasum {} + | sort)"
run
AFTER="$(find "$CFG" "$PROJ" -type f -exec shasum {} + | sort)"
if [[ "$BEFORE" == "$AFTER" ]]; then ok "writes nothing"; else bad "files changed"; fi

echo "PASS=$PASS FAIL=$FAIL"
[[ "$FAIL" -eq 0 ]]
