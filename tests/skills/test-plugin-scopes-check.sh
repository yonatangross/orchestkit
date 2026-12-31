#!/usr/bin/env bash
# Fixture tests for src/skills/doctor/scripts/check-plugin-scopes.cjs
# (#5955). Every case runs in a throwaway HOME; the real ~/.claude is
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

# run [FOLDER] [VAR=VALUE]...
run() {
  local dir="${1:-$PROJ}"
  if [[ $# -gt 0 ]]; then shift; fi
  set +e
  OUT=$(env -i PATH="$PATH" HOME="$TMP/home" "$@" node "$CHECK" --project-dir "$dir" --managed-settings "$MANAGED" 2>&1)
  RC=$?
  set -e
}

worktree() { # linked worktree of PROJ at $TMP/wt
  mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt/.claude"
  printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
  printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
}

echo "plugin scopes (#5955)"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
run
expect "older project copy first: warns and names it" 1 \
  "+installed here as project 12.2.1, user 12.3.0. In this folder: Claude Code selects 12.2.1 (project)" \
  "+Marketplace policy or folder trust can still keep it from loading" \
  "+claude plugin update ork@orchestkit --scope project" \
  "+can be removed with \`claude plugin uninstall\`." \
  "-claude plugin uninstall ork" \
  "-update ork@orchestkit --scope user"

fresh
records ork@orchestkit user:12.3.0 project:12.2.1:proj
run
expect "user record first: the user copy loads, the older project copy gets the command" 1 \
  "+selects 12.3.0 (user)" \
  "+claude plugin update ork@orchestkit --scope project"

fresh
records hq@mk local:1.0.0:proj user:2.0.0
run
expect "any plugin, local scope" 1 "+selects 1.0.0 (local)" \
  "+claude plugin update hq@mk --scope local"

fresh
records ork@orchestkit user:12.4.0 project:12.4.0:proj
run
expect "same version at two scopes: info only" 0 "+INFO plugin-scopes ork@orchestkit" "-WARN" "-claude plugin"

fresh
records ork@orchestkit project:12.2.1:elsewhere user:12.3.0
run
expect "a record for another project does not count" 0 "+OK plugin-scopes" "-WARN"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
run "$PROJ/sub"
expect "git subfolder: the project copy still applies" 1 "+selects 12.2.1 (project)"

# The root's shared project file does not reach a session in a subfolder.
UNDECIDED_PROJECT="+could not check (the project settings could not be resolved)"
UNDECIDED_LOCAL="+could not check (the local settings could not be resolved)"
for pair in false:true true:false; do
  if [[ "$pair" == false:true ]]; then DECIDED="+selects 12.3.0 (user)"; else DECIDED="+no copy loads, the plugin is disabled by"; fi
  fresh
  records ork@orchestkit user:12.3.0 user:12.4.0
  settings "$CFG/settings.json" "\"ork@orchestkit\":${pair%:*}"
  settings "$PROJ/.claude/settings.json" "\"ork@orchestkit\":${pair#*:}"
  run "$PROJ/sub"
  expect "git subfolder, user:root $pair: the root project file decides nothing" 1 "$UNDECIDED_PROJECT" "-selects" "-no copy loads"
  run
  expect "same files at the repo root, $pair: the project file decides" 1 "$DECIDED"
  mv "$PROJ/.claude/settings.json" "$PROJ/.claude/settings.local.json"
  run "$PROJ/sub"
  expect "git subfolder, user:root local $pair: not decided" 1 "$UNDECIDED_LOCAL" "-selects" "-no copy loads"
  run
  expect "same local file at the root, $pair: decides" 1 "$DECIDED"

  # A linked worktree and a repo at home do not pass the root local file down.
  worktree
  mkdir -p "$TMP/wt/a/b" "$TMP/home/.git" "$TMP/home/a/b"
  mv "$PROJ/.claude/settings.local.json" "$TMP/wt/.claude/settings.local.json"
  run "$TMP/wt/a/b"
  expect "linked worktree subfolder, user:root local $pair: not decided" 1 "$UNDECIDED_LOCAL" "-selects" "-no copy loads"
  mv "$TMP/wt/.claude/settings.local.json" "$CFG/settings.local.json"
  run "$TMP/home/a/b"
  expect "home repo subfolder, user:root local $pair: not decided" 1 "$UNDECIDED_LOCAL" "-selects" "-no copy loads"
  rm "$CFG/settings.local.json"
  mkdir -p "$PROJ/sub/mid/deep" "$PROJ/sub/mid/.claude"
  settings "$PROJ/sub/mid/.claude/settings.json" "\"ork@orchestkit\":${pair#*:}"
  run "$PROJ/sub/mid/deep"
  expect "a folder between root and here, $pair: not decided" 1 "$UNDECIDED_PROJECT" "-selects" "-no copy loads"
done

fresh
records ork@orchestkit user:12.3.0 user:12.4.0
settings "$PROJ/.claude/settings.json" '"hq@mk":true'
run "$PROJ/sub"
expect "git subfolder: a root project file without a relevant key changes nothing" 1 "+selects 12.3.0 (user)"

# Home is the repo root: its project file is the user file, the subfolder's is not.
fresh
records ork@orchestkit user:12.3.0 user:12.4.0
mkdir -p "$TMP/home/.git" "$TMP/home/code/.claude"
run "$TMP/home/code"
expect "home is the repo: the user file still decides" 1 "+selects 12.3.0 (user)"
settings "$TMP/home/code/.claude/settings.json" '"ork@orchestkit":false'
run "$TMP/home/code"
expect "home is the repo: the subfolder's own project file decides nothing" 1 "$UNDECIDED_PROJECT" "-selects" "-no copy loads"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
mkdir -p "$PROJ/.git/worktrees/wt" "$TMP/wt"
printf 'gitdir: %s\n' "$PROJ/.git/worktrees/wt" > "$TMP/wt/.git"
printf '../..\n' > "$PROJ/.git/worktrees/wt/commondir"
run "$TMP/wt"
expect "linked worktree: the main checkout's project copy applies" 1 "+selects 12.2.1 (project)"

run "$TMP/other"
expect "unrelated folder: only the user copy applies" 0 "+OK plugin-scopes"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
settings "$PROJ/.claude/settings.local.json" '"ork@orchestkit":false'
run
expect "disabled plugin: says no copy loads" 1 "+no copy loads, the plugin is disabled by local settings"

fresh
records ork@orchestkit managed:12.0.0 user:12.3.0
run
expect "managed copy: does not guess which loads" 1 "+could not check (a managed copy" "+ask them to update it"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
rm -rf "$CFG/plugins/cache/ork-orchestkit/12.2.1"
run
expect "missing cache folder: does not guess" 1 "+could not check (the project copy's folder is missing"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
mkdir -p "$CFG/plugins/cache/ork-orchestkit/12.3.0/skills/doctor/scripts"
cp "$CHECK" "$CFG/plugins/cache/ork-orchestkit/12.3.0/skills/doctor/scripts/"
CHECK_SRC="$CHECK"
CHECK="$CFG/plugins/cache/ork-orchestkit/12.3.0/skills/doctor/scripts/check-plugin-scopes.cjs"
run
CHECK="$CHECK_SRC"
expect "session still on another copy: says so" 1 "+selects 12.2.1 (project)" "+this session runs 12.3.0 (user)"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
settings "$CFG/settings.json" '"hq@mk":true'
run
expect "no enablement entry: no copy loads" 1 "+no copy loads, no settings level enables" "-selects"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
printf '{"enabledPlugins":' > "$PROJ/.claude/settings.local.json"
run
expect "broken local settings, two copies: could not check, no copy named" 1 \
  "+could not check (the local settings could not be resolved)" "-selects" "-claude plugin uninstall ork"

fresh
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

fresh
records ork@orchestkit user:12.3.0 local:12.2.1:proj
run
expect "older local copy: update names the local scope" 1 \
  "+update ork@orchestkit --scope local" "-update ork@orchestkit --scope user"

for pair in "12.2.1+build.1 12.4.0 project" "12.4.0-rc.1 12.4.0-rc.2 project" "12.4.0-rc.10 12.4.0-rc.9 user" "12.4.0 12.4.0-rc.1 user"; do
  read -r a b older <<< "$pair"
  fresh
  records ork@orchestkit "project:$a:proj" "user:$b"
  run
  other=user; [[ "$older" == user ]] && other=project
  expect "SemVer order $a vs $b: only the $older copy is updated" 1 \
    "+Update the older copy" "+--scope $older" "-update ork@orchestkit --scope $other"
done

for pair in "12.4.0+a 12.4.0+b" "abc123 12.4.0"; do
  read -r a b <<< "$pair"
  fresh
  records ork@orchestkit "project:$a:proj" "user:$b"
  run
  expect "uncertain order $a vs $b: update each copy and say so" 1 \
    "+order is not certain" "+update ork@orchestkit --scope project" \
    "+update ork@orchestkit --scope user" "-claude plugin uninstall ork"
done

fresh
records ork@orchestkit user:13.0.0
run
expect "ork 13 alone: clean, no word about guards" 0 "+OK plugin-scopes" "-WARN" "-guard"

echo "shared name"
fresh
records ork@orchestkit user:12.4.0 and ork-alpha@orchestkit user:12.5.0
settings "$CFG/settings.json" '"ork@orchestkit":true,"ork-alpha@orchestkit":true'
run
expect "ork and ork-alpha both on: warns" 1 "+WARN shared-name: ork and ork-alpha"
settings "$CFG/settings.json" '"ork@orchestkit":true,"ork-alpha@orchestkit":false'
run
expect "ork-alpha off: no warning" 0 "-shared-name"

echo "fail closed and no secrets"

fresh
run
expect "no plugin records: could not check, never OK" 2 "+UNOBSERVABLE plugin records are missing" "-OK "

printf '{"version":2,' > "$CFG/plugins/installed_plugins.json"
run
expect "broken plugin records" 2 "+UNOBSERVABLE plugin records are not readable" "-OK "

fresh
records ork@orchestkit user:12.3.0 user:12.4.0
printf '{"env":{"API_TOKEN":"sk-fixture-secret"},' > "$CFG/settings.json"
run
expect "broken settings: could not check, content not echoed" 1 \
  "+the user settings could not be resolved" "-selects" "-sk-fixture-secret"

fresh
records ork@orchestkit user:12.3.0 user:12.4.0
printf '{"env":{"API_TOKEN":"sk-fixture-secret"}}\n' > "$CFG/settings.json"
run
expect "settings values are never printed" 1 "-sk-fixture-secret" "-API_TOKEN"

fresh
# shellcheck disable=SC2016 # the hostile id must stay literal
records 'x$(id)@mk' user:1.0.0
run
expect "an id that is not a plain name is not echoed" 2 "+unexpected shape" '-x$(id)'

echo "round 3: OK must be proven"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
settings "$CFG/settings.json" '"ork@orchestkit":"false"'
run
expect "enablement that is not a boolean: could not check" 1 "+the user settings could not be resolved" "-selects"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
printf '{' > "$MANAGED"
run
expect "broken managed settings: could not check" 1 "+the managed settings could not be resolved" "-selects"

fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
rm -rf "${CFG:?}/plugins/cache/ork-orchestkit/12.2.1"; printf 'x' > "$CFG/plugins/cache/ork-orchestkit/12.2.1"; run
expect "selected copy path is a file" 1 "+could not check (the project copy" "-selects"

fresh; records ork@orchestkit user:12.4.0
mkdir -p "$PROJ/sub/deeper"; records ork@orchestkit project:12.2.1:proj/sub user:12.3.0; run "$PROJ/sub/deeper"
expect "a record for a parent folder inside the repo is unclear" 2 "+UNOBSERVABLE" "-OK plugin-scopes"
fresh; records ork@orchestkit user:12.4.0
node -e 'const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f));d.version=3;fs.writeFileSync(f,JSON.stringify(d))' "$CFG/plugins/installed_plugins.json"; run
expect "an unknown records format" 2 "+UNOBSERVABLE" "-OK "
fresh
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
fresh
records ork@orchestkit project:12.2.1:proj user:12.3.0
BEFORE="$(find "$CFG" "$PROJ" -type f -exec shasum {} + | sort)"
run
AFTER="$(find "$CFG" "$PROJ" -type f -exec shasum {} + | sort)"
if [[ "$BEFORE" == "$AFTER" ]]; then ok "writes nothing"; else bad "files changed"; fi

echo "PASS=$PASS FAIL=$FAIL"
[[ "$FAIL" -eq 0 ]]
