#!/usr/bin/env bash
# Print the hook bundle names the build produces, one per line (pretool, ...).
#
# Source of truth: the `entryPoints` object in src/hooks/esbuild.config.mjs. A
# tracked dist/<name>.mjs whose name is not printed here is an orphan: nothing
# builds it and run-hook.mjs never loads it. Used by the release-owned guards
# (which allow ONLY the deletion of an orphan) and by
# tests/plugins/test-directory-scan-surface.sh.
#
# Usage: hook-bundle-names.sh [repo-root]
# Fails (exit 1) when it cannot read a name, so a caller never mistakes an
# unreadable config for "no bundles" and treats every bundle as an orphan.
set -euo pipefail
root="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
config="$root/src/hooks/esbuild.config.mjs"
[ -f "$config" ] || { echo "hook-bundle-names: missing $config" >&2; exit 1; }
names="$(awk '
  /^const entryPoints = \{/ { inside = 1; next }
  inside && /^\};/ { exit }
  inside && match($0, /^[[:space:]]*[A-Za-z0-9_-]+:/) {
    name = substr($0, RSTART, RLENGTH - 1)
    gsub(/[[:space:]]/, "", name)
    print name
  }
' "$config")"
[ -n "$names" ] || { echo "hook-bundle-names: no entryPoints read from $config" >&2; exit 1; }
printf '%s\n' "$names"
