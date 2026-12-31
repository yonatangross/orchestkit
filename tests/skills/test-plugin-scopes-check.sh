#!/usr/bin/env bash
# Fixture tests for src/skills/doctor/scripts/check-plugin-scopes.cjs
# (#5955, #5956). Every case runs in a throwaway HOME; the real ~/.claude is
# never read.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="${CHECK_PLUGIN_SCOPES:-$ROOT/src/skills/doctor/scripts/check-plugin-scopes.cjs}"
[[ -f "$CHECK" ]] || { echo "FAIL: $CHECK missing"; exit 1; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-scopes.XXXXXX")"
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
GUARDS_ON='"ork@orchestkit":true,"ork-guards@orchestkit":true'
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

# The root's shared project file does not reach a session in a subfolder.
for pair in false:true true:false; do
  fresh; marketplace false
  records ork@orchestkit user:12.4.0 and ork-guards@orchestkit user:13.0.0
  settings "$CFG/settings.json" "$ORK_ON,\"ork-guards@orchestkit\":${pair%:*}"
  settings "$PROJ/.claude/settings.json" "\"ork-guards@orchestkit\":${pair#*:}"
  run "$PROJ/sub"
  expect "git subfolder, user:root $pair: the root project file decides nothing" 2 \
    "+UNOBSERVABLE guard-move: ork-guards is installed, but the project settings could not be resolved" "-OK guard-move" "-WARN"
  if [[ "$pair" == false:true ]]; then
    run
    expect "same files at the repo root: the project file decides" 0 "+OK guard-move"
  fi
  mv "$PROJ/.claude/settings.json" "$PROJ/.claude/settings.local.json"
  run "$PROJ/sub"
  expect "git subfolder, user:root local $pair: not decided" 2 "+the local settings could not be resolved" "-OK guard-move" "-WARN"
  if [[ "$pair" == false:true ]]; then run; expect "same local file at the root: decides" 0 "+OK guard-move"; fi

  # A linked worktree and a repo at home do not pass the root local file down.
  mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt/.claude" "$TMP/wt/a/b" "$TMP/home/.git" "$TMP/home/a/b"
  printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
  printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
  mv "$PROJ/.claude/settings.local.json" "$TMP/wt/.claude/settings.local.json"
  run "$TMP/wt/a/b"
  expect "linked worktree subfolder, user:root local $pair: not decided" 2 "+the local settings could not be resolved" "-OK guard-move" "-WARN"
  mv "$TMP/wt/.claude/settings.local.json" "$CFG/settings.local.json"
  run "$TMP/home/a/b"
  expect "home repo subfolder, user:root local $pair: not decided" 2 "+the local settings could not be resolved" "-OK guard-move" "-WARN"
  rm "$CFG/settings.local.json"
  mkdir -p "$PROJ/sub/mid/deep" "$PROJ/sub/mid/.claude"
  settings "$PROJ/sub/mid/.claude/settings.json" "\"ork-guards@orchestkit\":${pair#*:}"
  run "$PROJ/sub/mid/deep"
  expect "a folder between root and here, $pair: not decided" 2 "+the project settings could not be resolved" "-OK guard-move" "-WARN"
done

fresh; marketplace false
records ork@orchestkit user:12.4.0 and ork-guards@orchestkit user:13.0.0
settings "$CFG/settings.json" "$GUARDS_ON"
settings "$PROJ/.claude/settings.json" '"hq@mk":true'
run "$PROJ/sub"
expect "git subfolder: a root project file without a relevant key changes nothing" 0 "+OK guard-move"
printf '{"disableAllHooks":true}\n' > "$PROJ/.claude/settings.json"
run "$PROJ/sub"
expect "git subfolder: root project disableAllHooks is not decided" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"

for file in wt/.claude home/.claude; do
  fresh; marketplace true
  records ork@orchestkit user:12.4.0
  settings "$CFG/settings.json" "$ORK_ON" '"env":{"DISABLE_UPDATES":"1"}'
  mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt/.claude" "$TMP/wt/a" "$TMP/home/.git" "$TMP/home/a"
  printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
  printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
  printf '{"env":{"DISABLE_UPDATES":"0"}}\n' > "$TMP/$file/settings.local.json"
  run "$TMP/${file%%/*}/a"
  expect "${file%%/*} subfolder: a root local update switch is not decided" 2 "+UNOBSERVABLE guard-move" "-WARN" "-OK guard-move"
done

# Home is the repo root: its project file is the user file, the subfolder's is not.
fresh; marketplace false
records ork@orchestkit user:12.4.0 and ork-guards@orchestkit user:13.0.0
settings "$CFG/settings.json" "$GUARDS_ON"
mkdir -p "$TMP/home/.git" "$TMP/home/code/.claude"
run "$TMP/home/code"
expect "home is the repo: the user file still decides" 0 "+OK guard-move"
settings "$TMP/home/code/.claude/settings.json" '"ork-guards@orchestkit":false'
run "$TMP/home/code"
expect "home is the repo: the subfolder's own project file gives no OK" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"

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

echo "guard move (#5956)"

fresh; marketplace true
records ork@orchestkit user:12.4.0
run
expect "auto-update on, ork 12, no ork-guards: warns" 1 "+WARN guard-move: auto-update is on" \
  "+turn auto-update off" "+/plugin install ork-guards@orchestkit" "-was not released"

fresh; marketplace false
records ork@orchestkit user:12.4.0
run
expect "auto-update off" 0 "+OK guard-move: auto-update is off"

fresh; marketplace false
records ork@orchestkit user:12.4.0
printf '{"extraKnownMarketplaces":{"orchestkit":{"autoUpdate":true}}}\n' > "$CFG/settings.json"
run
expect "a settings declaration wins over known_marketplaces.json" 1 \
  "+extraKnownMarketplaces in user settings" "+set autoUpdate to false"

fresh; marketplace true
records ork@orchestkit user:12.4.0
run "$PROJ" DISABLE_AUTOUPDATER=1
expect "DISABLE_AUTOUPDATER in the process only: off here, unknown elsewhere" 2 "+DISABLE_AUTOUPDATER" "-OK guard-move"
run "$PROJ" DISABLE_AUTOUPDATER=1 FORCE_AUTOUPDATE_PLUGINS=1
expect "FORCE_AUTOUPDATE_PLUGINS turns it back on" 1 "+WARN guard-move"

guarded() { # enabled-body
  fresh; marketplace true
  records ork@orchestkit user:12.4.0 and ork-guards@orchestkit user:13.0.0
  settings "$CFG/settings.json" "$1"
}

guarded "$GUARDS_ON"; run
expect "ork-guards installed and enabled" 0 "+OK guard-move: ork-guards is installed and enabled"
guarded "$ORK_ON"; run
expect "ork-guards with no enablement entry: warns" 1 "+installed but not on here (no settings level" "-OK guard-move"
guarded "$GUARDS_ON"; settings "$PROJ/.claude/settings.local.json" '"ork-guards@orchestkit":false'; run
expect "ork-guards disabled: warns" 1 "+installed but not on here (disabled by local" "-OK guard-move"
guarded "$GUARDS_ON"; rm -rf "${CFG:?}/plugins/cache/ork-guards-orchestkit"; run
expect "ork-guards folder missing: warns" 1 "+folder is missing from the plugin cache" "-OK guard-move"
guarded "$GUARDS_ON"; printf '{' > "$PROJ/.claude/settings.local.json"; run
expect "ork-guards enabled but local settings broken" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded "$GUARDS_ON"; printf '{' > "$MANAGED"; run
expect "ork-guards enabled but managed settings broken" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded '"ork@orchestkit":true,"ork-guards@orchestkit":"false"'; run
expect "ork-guards enablement that is not a boolean" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded "$GUARDS_ON"; printf '{"strictKnownMarketplaces":[]}' > "$MANAGED"; run
expect "managed marketplace restriction: no OK" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"

for value in '"true"' 1 null '{}'; do
  fresh; marketplace "$value"
  records ork@orchestkit user:12.4.0
  run
  expect "known autoUpdate $value: could not check" 2 "+is not true or false" "-OK guard-move"
  fresh; marketplace false
  records ork@orchestkit user:12.4.0
  settings "$CFG/settings.json" "$ORK_ON" "\"extraKnownMarketplaces\":{\"orchestkit\":{\"autoUpdate\":$value}}"
  run
  expect "declared autoUpdate $value: could not check" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
done

declare_auto() { # FILE true|false
  settings "$1" "$ORK_ON" "\"extraKnownMarketplaces\":{\"orchestkit\":{\"autoUpdate\":$2}}"
}
fresh; marketplace false; records ork@orchestkit user:12.4.0
declare_auto "$CFG/settings.json" true; declare_auto "$MANAGED" false; run
expect "managed declaration wins over user" 0 "+auto-update is off" "+in managed settings"
fresh; marketplace false; records ork@orchestkit user:12.4.0
declare_auto "$CFG/settings.json" false; declare_auto "$PROJ/.claude/settings.json" true
declare_auto "$PROJ/.claude/settings.local.json" false; run
expect "local declaration wins over project and user" 0 "+auto-update is off" "+in local settings"
fresh; marketplace false; records ork@orchestkit user:12.4.0
declare_auto "$PROJ/.claude/settings.json" true; declare_auto "$CFG/settings.json" false; run
expect "project declaration wins over user in this folder" 1 "+in project settings"
fresh; marketplace true; records ork@orchestkit user:12.4.0
declare_auto "$PROJ/.claude/settings.json" false; run
expect "project false does not hide auto-update elsewhere" 1 "+for sessions in other folders (off for this one)"

envfile() { settings "$1" "$ORK_ON" "\"env\":{\"$2\":\"$3\"}"; }
env_case() { fresh; marketplace true; records ork@orchestkit user:12.4.0; }
env_case; envfile "$CFG/settings.json" DISABLE_AUTOUPDATER 1; envfile "$MANAGED" DISABLE_AUTOUPDATER 0; run
expect "managed env 0 wins over user env 1" 1 "+WARN guard-move"
env_case; envfile "$CFG/settings.json" DISABLE_AUTOUPDATER 0; envfile "$MANAGED" DISABLE_AUTOUPDATER 1; run
expect "managed env 1 wins over user env 0" 0 "+auto-update is off" "+(an environment variable)"
env_case; envfile "$CFG/settings.json" DISABLE_AUTOUPDATER 0; run "$PROJ" DISABLE_AUTOUPDATER=1
expect "a settings env value overwrites the shell" 1 "+WARN guard-move"
env_case; envfile "$PROJ/.claude/settings.json" DISABLE_UPDATES 1; run
expect "project env off does not cover other folders" 1 "+for sessions in other folders (off for this one)"
env_case; envfile "$CFG/settings.json" CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC 0; run
expect "nonessential traffic 0: docs disagree, could not check" 2 "+could not be resolved" "-OK guard-move"
env_case; run "$PROJ" DISABLE_AUTOUPDATER=1 FORCE_AUTOUPDATE_PLUGINS=true
expect "an unclear FORCE value: could not check" 2 "+could not be resolved" "-OK guard-move"

fresh; marketplace true
records ork@orchestkit user:13.0.0
run
expect "ork 13, no ork-guards: warns with the install command" 1 \
  "+WARN guard-move: No command guards. OrchestKit 13.0.0 removed them from ork. To add them, run: /plugin install ork-guards@orchestkit" "-OK guard-move"
fresh; marketplace false
records ork@orchestkit user:13.1.0
run
expect "ork 13, no ork-guards, auto-update off: still warns" 1 "+WARN guard-move: No command guards" "-OK guard-move"
fresh; marketplace false
records ork@orchestkit project:13.0.0:proj user:12.4.0
run
expect "one ork copy is 13, no ork-guards: warns" 1 "+WARN guard-move: No command guards" "-OK guard-move"
fresh; marketplace false
records ork@orchestkit user:13.0.0 and ork-guards@orchestkit user:13.0.0
settings "$CFG/settings.json" "$ORK_ON"
run
expect "ork 13, ork-guards off: warns with the enable command" 1 \
  "+installed but not on here (no settings level" "+/plugin enable ork-guards@orchestkit" "-OK guard-move"
settings "$CFG/settings.json" "$GUARDS_ON"
run
expect "ork 13, ork-guards on" 0 "+OK guard-move: ork-guards is installed and enabled" "-WARN"
rm -rf "${CFG:?}/plugins/cache/ork-guards-orchestkit"; run
expect "ork 13, ork-guards folder missing: warns" 1 "+folder is missing from the plugin cache" "-OK guard-move"
for version in 13.0.0-rc.1 abc123; do
  fresh; marketplace false
  records ork@orchestkit "user:$version"
  run
  expect "ork $version: could not check" 2 "+UNOBSERVABLE guard-move" "-OK guard-move" "-No command guards"
done

echo "shared name"
fresh; marketplace false
records ork@orchestkit user:12.4.0 and ork-alpha@orchestkit user:12.5.0
settings "$CFG/settings.json" '"ork@orchestkit":true,"ork-alpha@orchestkit":true'
run
expect "ork and ork-alpha both on: warns" 1 "+WARN shared-name: ork and ork-alpha"
settings "$CFG/settings.json" '"ork@orchestkit":true,"ork-alpha@orchestkit":false'
run
expect "ork-alpha off: no warning" 0 "-shared-name"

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
expect "no known_marketplaces.json" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"

fresh; marketplace false
records ork@orchestkit user:12.4.0
printf '{"env":{"API_TOKEN":"sk-fixture-secret"},' > "$CFG/settings.json"
run
expect "broken settings: could not check, content not echoed" 2 \
  "+the user settings could not be resolved" "-OK guard-move" "-sk-fixture-secret"

fresh; marketplace true
records ork@orchestkit user:12.4.0
printf '{"env":{"API_TOKEN":"sk-fixture-secret"}}\n' > "$CFG/settings.json"
run
expect "settings values are never printed" 1 "-sk-fixture-secret" "-API_TOKEN"

fresh; marketplace false
# shellcheck disable=SC2016 # the hostile id must stay literal
records 'x$(id)@mk' user:1.0.0
run
expect "an id that is not a plain name is not echoed" 2 "+unexpected shape" '-x$(id)'

echo "round 3: OK must be proven"

worktree() { # linked worktree of PROJ at $TMP/wt
  mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt/.claude"
  printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
  printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
}
wtl="$TMP/wt/.claude/settings.local.json"
mainl="$PROJ/.claude/settings.local.json"

guarded "$GUARDS_ON"; worktree
settings "$wtl" '"ork-guards@orchestkit":false'; settings "$mainl" "$ORK_ON"; run "$TMP/wt"
expect "worktree: a key only the worktree file sets still counts" 1 "+disabled by local" "-OK guard-move"
guarded "$GUARDS_ON"; worktree; settings "$wtl" '"ork-guards@orchestkit":false'; run "$TMP/wt"
expect "worktree: a worktree file alone counts" 1 "+disabled by local" "-OK guard-move"
guarded "$GUARDS_ON"; worktree
settings "$wtl" '"ork-guards@orchestkit":false'; settings "$mainl" '"ork-guards@orchestkit":true'; run "$TMP/wt"
expect "worktree: the main file wins per key" 0 "+OK guard-move: ork-guards"
env_case; worktree; envfile "$CFG/settings.json" DISABLE_UPDATES 1; envfile "$wtl" DISABLE_UPDATES 0
settings "$mainl" "$ORK_ON"; run "$TMP/wt"
expect "worktree: env from the worktree file is not skipped" 1 "+WARN guard-move"

for key in DISABLE_UPDATES DISABLE_AUTOUPDATER CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC; do
  for level in settings.json settings.local.json; do
    env_case; envfile "$PROJ/.claude/$level" "$key" 1; run "$PROJ" "$key=1"
    expect "other folders: $level sets $key, the inherited value proves nothing" 2 \
      "+UNOBSERVABLE guard-move" "+$key" "-OK guard-move"
  done
done
env_case; run "$PROJ" DISABLE_UPDATES=1
expect "off in this process only is not off elsewhere" 2 "+DISABLE_UPDATES" "-OK guard-move"
env_case; envfile "$CFG/settings.json" DISABLE_UPDATES 1; run "$PROJ" DISABLE_UPDATES=1
expect "off in user settings is off" 0 "+OK guard-move: auto-update is off"

gdir() { printf '%s' "$CFG/plugins/cache/ork-guards-orchestkit/13.0.0"; }
guarded "$GUARDS_ON"; rm -rf "${CFG:?}/plugins/cache/ork-guards-orchestkit/13.0.0"; printf 'x' > "$(gdir)"; run
expect "guard path is a file" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded "$GUARDS_ON"; rm -rf "${CFG:?}/plugins/cache/ork-guards-orchestkit"; printf 'x' > "$CFG/plugins/cache/ork-guards-orchestkit"; run
expect "guard path cannot be stat'ed" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded "$GUARDS_ON"; rm -rf "${CFG:?}/plugins/cache/ork-guards-orchestkit/13.0.0/.claude-plugin"; run
expect "guard folder with no plugin manifest" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
fresh; marketplace false
records ork@orchestkit project:12.2.1:proj user:12.3.0
rm -rf "${CFG:?}/plugins/cache/ork-orchestkit/12.2.1"; printf 'x' > "$CFG/plugins/cache/ork-orchestkit/12.2.1"; run
expect "selected copy path is a file" 1 "+could not check (the project copy" "-selects"

hooks_case() { # FILE BODY
  guarded "$GUARDS_ON"
  case "$1" in
    "$CFG/settings.json") settings "$1" "$GUARDS_ON" "$2" ;;
    *) settings "$1" '' "$2" ;;
  esac
  run
}
for f in "$MANAGED" "$CFG/settings.json" "$PROJ/.claude/settings.json" "$PROJ/.claude/settings.local.json"; do
  hooks_case "$f" '"disableAllHooks":true'
  expect "disableAllHooks in ${f##*/}" 1 "+disableAllHooks" "-OK guard-move"
done
hooks_case "$MANAGED" '"allowManagedHooksOnly":true'
expect "allowManagedHooksOnly" 1 "+allowManagedHooksOnly" "-OK guard-move"
guarded "$GUARDS_ON"; settings "$MANAGED" '"ork-guards@orchestkit":true' '"allowManagedHooksOnly":true'; run
expect "allowManagedHooksOnly with a forced plugin: no OK either way" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
hooks_case "$MANAGED" '"disableAllHooks":"yes"'
expect "disableAllHooks that is not a boolean" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded "$GUARDS_ON"; settings "$PROJ/.claude/settings.local.json" "$GUARDS_ON"; printf '{' > "$CFG/settings.json"; run
expect "a broken lower level could turn hooks off" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"
guarded "$GUARDS_ON"; settings "$CFG/settings.json" "$GUARDS_ON" '"disableAllHooks":true'; settings "$PROJ/.claude/settings.json" '' '"disableAllHooks":false'; run
expect "a lower disableAllHooks that a higher level undoes: no OK" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"

fresh; marketplace false; records ork@orchestkit user:12.4.0
mkdir -p "$PROJ/sub/deeper"; records ork@orchestkit project:12.2.1:proj/sub user:12.3.0; run "$PROJ/sub/deeper"
expect "a record for a parent folder inside the repo is unclear" 2 "+UNOBSERVABLE" "-OK plugin-scopes"
fresh; marketplace false; records ork@orchestkit user:12.4.0
node -e 'const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f));d.version=3;fs.writeFileSync(f,JSON.stringify(d))' "$CFG/plugins/installed_plugins.json"; run
expect "an unknown records format" 2 "+UNOBSERVABLE" "-OK "
fresh; marketplace true; records ork@orchestkit user:12.4.0
declare_auto "$CFG/settings.json" false
settings "$PROJ/.claude/settings.json" "$ORK_ON" '"extraKnownMarketplaces":{"orchestkit":{}}'; run
expect "a higher entry without autoUpdate: could not check" 2 "+UNOBSERVABLE guard-move" "-OK guard-move"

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
