#!/usr/bin/env bash
# Print the hook bundle names a given tree builds, one per line.
#
# Source of truth: src/hooks/bundles.json, the same file esbuild.config.mjs
# builds from. A tree from before that file is read from the literal
# `const entryPoints = { ... };` block in esbuild.config.mjs instead.
#
# Usage:
#   hook-bundle-names.sh --dir <root>   files on disk
#   hook-bundle-names.sh --rev <rev>    a commit (the guard's base and head)
#   hook-bundle-names.sh --index        the staged tree (pre-commit)
#
# The release-owned guards delete-allow a bundle only when its name is absent
# from BOTH the base and the head list, so a partial list would unprotect a
# bundle. Anything not read completely is an error (exit 1), never a shorter list.
set -euo pipefail

die() { echo "hook-bundle-names: $*" >&2; exit 1; }

mode="${1:-}"
ref="${2:-}"
case "$mode" in
  --dir) [ -d "$ref" ] || die "not a directory: $ref" ;;
  --rev) git rev-parse --verify --quiet "${ref}^{commit}" >/dev/null || die "not a commit: $ref" ;;
  --index) ;;
  *) die "usage: --dir <root> | --rev <rev> | --index" ;;
esac

has() {
  case "$mode" in
    --dir) [ -f "$ref/$1" ] ;;
    --rev) git cat-file -e "${ref}:$1" 2>/dev/null ;;  # silent: absence is the answer
    --index) git cat-file -e ":$1" 2>/dev/null ;;      # silent: absence is the answer
  esac
}
read_file() {
  case "$mode" in
    --dir) cat "$ref/$1" ;;
    --rev) git cat-file blob "${ref}:$1" ;;
    --index) git cat-file blob ":$1" ;;
  esac
}

inventory="src/hooks/bundles.json"
legacy="src/hooks/esbuild.config.mjs"

if has "$inventory"; then
  # exactly one flat object of name -> non-empty source path
  names="$(read_file "$inventory" | jq -r -s '
    if length == 1
       and (.[0] | type) == "object" and (.[0] | length) > 0
       and all(.[0] | to_entries[];
             (.key | test("\\A[A-Za-z0-9_-]+\\z")) and (.value | type) == "string" and (.value | length) > 0)
    then .[0] | keys_unsorted[]
    else error("not one flat object of bundle names")
    end')" || die "cannot read $inventory completely"
else
  has "$legacy" || die "neither $inventory nor $legacy"
  # every line inside the block must be blank, a comment, or `name: 'path',`
  names="$(read_file "$legacy" | awk -v q="'" '
    BEGIN {
      key = "[\"" q "]?[A-Za-z0-9_-]+[\"" q "]?"
      entry = "^[[:space:]]*" key "[[:space:]]*:[[:space:]]*" q "[^" q "]*" q "[[:space:]]*,?[[:space:]]*(//.*)?$"
      quoted_value = "^[[:space:]]*" key "[[:space:]]*:[[:space:]]*\"[^\"]*\"[[:space:]]*,?[[:space:]]*(//.*)?$"
    }
    /^const entryPoints = \{[[:space:]]*$/ { inside = 1; next }
    inside && /^\};/ { closed = 1; exit }
    inside {
      if ($0 ~ /^[[:space:]]*(\/\/.*)?$/) next
      if ($0 !~ entry && $0 !~ quoted_value) { bad = 1; exit }
      name = $0
      sub(/:.*/, "", name)
      gsub(/[[:space:]"]/, "", name)
      gsub(q, "", name)
      print name
    }
    END { if (bad || !closed) exit 1 }
  ')" || die "cannot read the entryPoints block in $legacy completely"
fi

[ -n "$names" ] || die "empty bundle list"
printf '%s\n' "$names"
