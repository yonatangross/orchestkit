#!/usr/bin/env bash
# The plugin directory validates the whole tree of the ref it tracks. The
# `directory` branch holds only plugins/ork; this checks the gate that guards
# it and the script that publishes it. One passing fixture, one failing
# fixture per rule, and a local bare repo for the publish script.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GATE="$REPO_ROOT/scripts/directory/check-directory-tree.sh"
PUBLISH="$REPO_ROOT/scripts/directory/publish-directory-branch.sh"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-dirgate.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf 'PASS %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf 'FAIL %s\n' "$1"; }

words() { local i; for ((i = 1; i <= $1; i++)); do printf 'word%s ' "$i"; done; printf '\n'; }

# A minimal tree that passes every rule.
good_tree() {
  local root="$1"
  mkdir -p "$root/plugins/ork/.claude-plugin"
  printf '{"name":"ork","license":"MIT"}\n' > "$root/plugins/ork/.claude-plugin/plugin.json"
  words 45 > "$root/plugins/ork/README.md"
}

# expect_rule <name> <rule id> <root>: the gate fails and names that rule only.
expect_rule() {
  local name="$1" rule="$2" root="$3" out rc hits
  out="$(bash "$GATE" "$root" 2>&1)"
  rc=$?
  hits="$(grep -o '^FAIL [a-z-]*' <<< "$out" | sort -u | tr '\n' ' ')"
  if [ "$rc" -ne 0 ] && [ "$hits" = "FAIL $rule " ]; then
    ok "$name"
  else
    bad "$name (rc=$rc, rules: ${hits:-none})"
    printf '%s\n' "$out" | sed 's/^/    /'
  fi
}

expect_pass() {
  local name="$1" target="$2" out rc
  out="$(bash "$GATE" "$target" 2>&1)"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    ok "$name"
  else
    bad "$name (rc=$rc)"
    printf '%s\n' "$out" | sed 's/^/    /'
  fi
}

# ---- gate ---------------------------------------------------------------

good_tree "$TMP/good"
expect_pass "a minimal plugin tree passes" "$TMP/good"

good_tree "$TMP/big-archive"
dd if=/dev/urandom of="$TMP/big-archive/blob.bin" bs=1048576 count=46 2>/dev/null
expect_rule "an archive of 45 MiB or more fails" archive-size "$TMP/big-archive"

good_tree "$TMP/big-unpacked"
dd if=/dev/zero of="$TMP/big-unpacked/zeros.bin" bs=1048576 count=256 2>/dev/null
expect_rule "256 MiB unpacked or more fails" unpacked-size "$TMP/big-unpacked"
rm -f "$TMP/big-unpacked/zeros.bin"

good_tree "$TMP/many"
mkdir -p "$TMP/many/f"
(cd "$TMP/many/f" && seq 1 10000 | xargs touch)
expect_rule "10000 files and folders or more fails" entries "$TMP/many"

for attr in export-ignore export-subst filter=lfs; do
  dir="$TMP/attr-${attr%%=*}"
  good_tree "$dir"
  printf '*.bin %s\n' "$attr" > "$dir/.gitattributes"
  expect_rule "$attr in .gitattributes fails" gitattributes "$dir"
done

good_tree "$TMP/attr-nested"
printf '*.md export-ignore\n' > "$TMP/attr-nested/plugins/ork/.gitattributes"
expect_rule "an attribute in a nested .gitattributes fails" gitattributes "$TMP/attr-nested"

good_tree "$TMP/attr-ok"
printf '# export-ignore is only mentioned here\nfilter/*.sh text eol=lf\n' > "$TMP/attr-ok/.gitattributes"
expect_pass "a comment or a path named filter is not an attribute" "$TMP/attr-ok"

good_tree "$TMP/big-file"
dd if=/dev/zero of="$TMP/big-file/plugins/ork/blob.bin" bs=1048576 count=5 2>/dev/null
expect_rule "a plugin file of 5 MiB or more fails" plugin-file-size "$TMP/big-file"

good_tree "$TMP/no-readme"
rm "$TMP/no-readme/plugins/ork/README.md"
expect_rule "a missing README fails" readme "$TMP/no-readme"

good_tree "$TMP/short-readme"
{ words 39; printf '```\n'; words 80; printf '```\n'; } > "$TMP/short-readme/plugins/ork/README.md"
expect_rule "words inside code fences do not count" readme "$TMP/short-readme"

good_tree "$TMP/forty"
words 40 > "$TMP/forty/plugins/ork/README.md"
expect_pass "exactly 40 words passes" "$TMP/forty"

good_tree "$TMP/no-license"
printf '{"name":"ork"}\n' > "$TMP/no-license/plugins/ork/.claude-plugin/plugin.json"
expect_rule "plugin.json without a license fails" license "$TMP/no-license"

good_tree "$TMP/no-manifest"
rm "$TMP/no-manifest/plugins/ork/.claude-plugin/plugin.json"
expect_rule "a missing plugin.json fails" manifest "$TMP/no-manifest"

# ---- publish ------------------------------------------------------------

g() { git -C "$TMP/work" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }

git init -q --bare "$TMP/origin.git"
git init -q "$TMP/work"
g remote add origin "$TMP/origin.git"
good_tree "$TMP/work"
printf 'outside the plugin\n' > "$TMP/work/other.txt"
g add -A && g commit -q -m v1

publish() {
  (cd "$TMP/work" && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid \
    GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid \
    bash "$PUBLISH" "$@" 2>&1)
}
remote_head() { git -C "$TMP/origin.git" rev-parse -q --verify refs/heads/directory 2>/dev/null; }
remote_files() { git -C "$TMP/origin.git" ls-tree -r --name-only refs/heads/directory 2>/dev/null | tr '\n' ' '; }

out="$(publish HEAD)"
rc=$?
first="$(remote_head)"
parents="$(git -C "$TMP/origin.git" rev-list --parents -n 1 refs/heads/directory 2>/dev/null | wc -w | tr -d ' ')"
if [ "$rc" -eq 0 ] && [ -n "$first" ] && [ "$parents" = "1" ] &&
  [ "$(remote_files)" = "plugins/ork/.claude-plugin/plugin.json plugins/ork/README.md " ]; then
  ok "the first run creates an orphan branch holding only plugins/ork"
else
  bad "first publish (rc=$rc, parents=$parents, files: $(remote_files))"
  printf '%s\n' "$out" | sed 's/^/    /'
fi

out="$(publish HEAD)"
rc=$?
if [ "$rc" -eq 0 ] && [ "$(remote_head)" = "$first" ]; then
  ok "an unchanged tree adds no commit"
else
  bad "unchanged publish (rc=$rc)"
fi

printf 'extra\n' > "$TMP/work/plugins/ork/extra.md"
g add -A && g commit -q -m v2
out="$(publish HEAD)"
rc=$?
second="$(remote_head)"
if [ "$rc" -eq 0 ] && [ "$second" != "$first" ] &&
  [ "$(git -C "$TMP/origin.git" rev-parse "$second^" 2>/dev/null)" = "$first" ]; then
  ok "a changed tree adds one commit on top, no force"
else
  bad "changed publish (rc=$rc)"
  printf '%s\n' "$out" | sed 's/^/    /'
fi

rm "$TMP/work/plugins/ork/README.md"
g add -A && g commit -q -m v3
out="$(publish HEAD)"
rc=$?
if [ "$rc" -ne 0 ] && [ "$(remote_head)" = "$second" ] && grep -q "^FAIL readme" <<< "$out"; then
  ok "a tree the gate rejects is not pushed"
else
  bad "gated publish (rc=$rc, head moved: $([ "$(remote_head)" = "$second" ] && echo no || echo yes))"
fi

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && [ "$PASS" -gt 0 ]
