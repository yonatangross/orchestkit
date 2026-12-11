#!/usr/bin/env bash
# Usage: check-directory-tree.sh <dir-or-ref>
#
# The plugin directory validates the whole tree of the branch or tag it
# follows, as GitHub archives it:
#   https://claude.com/docs/plugins/pre-submission-checklist
# This checks a tree (the root that holds plugins/ork) against those limits,
# with a margin on the archive size. Every broken rule is printed as
# "FAIL <rule> ..." and the exit status is 1.
set -euo pipefail

TARGET="${1:?usage: check-directory-tree.sh <dir-or-ref>}"
PLUGIN=plugins/ork
MIB=1048576
MAX_ARCHIVE=$((45 * MIB))
MAX_UNPACKED=$((256 * MIB))
MAX_ENTRIES=10000
MAX_PLUGIN_FILE=$((5 * MIB))
MIN_README_WORDS=40

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/ork-dircheck.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT

if [ -d "$TARGET" ]; then
  ROOT="$(cd "$TARGET" && pwd)"
else
  # A ref: write its tree out through a private index. Unlike `git archive`
  # this ignores export-ignore, so an attribute cannot hide a file from the
  # checks below.
  git rev-parse -q --verify "${TARGET}^{tree}" > /dev/null || { echo "not a directory or a git ref: $TARGET" >&2; exit 2; }
  ROOT="$SCRATCH/tree"
  mkdir -p "$ROOT"
  GIT_INDEX_FILE="$SCRATCH/index" git read-tree "$TARGET"
  GIT_INDEX_FILE="$SCRATCH/index" git checkout-index -a --prefix="$ROOT/"
fi

FAILED=0
fail() { printf 'FAIL %s %s\n' "$1" "$2"; FAILED=1; }
mib() { awk -v b="$1" 'BEGIN { printf "%.1f MiB", b / 1048576 }'; }
size_of() { wc -c < "$1" | tr -d ' '; }

cd "$ROOT"
list() { find . -mindepth 1 -name .git -prune -o "$@"; }

archive=$(list \( -type f -o -type l \) -print0 | COPYFILE_DISABLE=1 tar --null -cf - -T - | gzip -6 | wc -c | tr -d ' ')
unpacked=$(list -type f -exec cat {} + | wc -c | tr -d ' ')
entries=$(list -print | wc -l | tr -d ' ')

echo "tree:     $TARGET"
echo "archive:  $(mib "$archive") (tar.gz; limit under $(mib $MAX_ARCHIVE))"
echo "unpacked: $(mib "$unpacked") (limit under $(mib $MAX_UNPACKED))"
echo "entries:  $entries files and folders (limit under $MAX_ENTRIES)"
[ "$archive" -lt "$MAX_ARCHIVE" ] || fail archive-size "$(mib "$archive") compressed"
[ "$unpacked" -lt "$MAX_UNPACKED" ] || fail unpacked-size "$(mib "$unpacked") unpacked"
[ "$entries" -lt "$MAX_ENTRIES" ] || fail entries "$entries files and folders"

# Attributes are the fields after the path pattern; comments do not count.
while IFS= read -r -d '' file; do
  hit=$(awk '!/^[[:space:]]*#/ { for (i = 2; i <= NF; i++) if ($i ~ /^[-!]?(export-ignore|export-subst|filter)(=.*)?$/) print $i }' "$file" | head -n 1)
  [ -z "$hit" ] || fail gitattributes "$hit in ${file#./}"
done < <(list -name .gitattributes -type f -print0)

if [ -d "$PLUGIN" ]; then
  while IFS= read -r -d '' file; do
    bytes=$(size_of "$file")
    [ "$bytes" -lt "$MAX_PLUGIN_FILE" ] || fail plugin-file-size "$file is $(mib "$bytes")"
  done < <(find "$PLUGIN" -type f -size +4000k -print0)
fi

words=0
if [ -f "$PLUGIN/README.md" ]; then
  words=$(awk '/^[[:space:]]*(```|~~~)/ { fenced = !fenced; next } !fenced { for (i = 1; i <= NF; i++) if ($i ~ /[[:alnum:]]/) n++ } END { print n + 0 }' "$PLUGIN/README.md")
fi
echo "README:   $words words outside code fences (limit at least $MIN_README_WORDS)"
[ "$words" -ge "$MIN_README_WORDS" ] || fail readme "$PLUGIN/README.md has $words words, needs $MIN_README_WORDS"

if [ ! -f "$PLUGIN/.claude-plugin/plugin.json" ]; then
  fail manifest "$PLUGIN/.claude-plugin/plugin.json is missing"
elif ! python3 -c 'import json,sys; v=json.load(open(sys.argv[1])).get("license"); sys.exit(0 if isinstance(v, str) and v.strip() else 1)' "$PLUGIN/.claude-plugin/plugin.json"; then
  fail license "$PLUGIN/.claude-plugin/plugin.json has no license"
fi

[ "$FAILED" -eq 0 ] && echo "OK: the tree is within the directory limits"
exit "$FAILED"
