#!/usr/bin/env bash
set -euo pipefail

# Vercel's image installs with "Bun 1" when it sees a bun.lock, not a fixed
# release. Install with the Bun that wrote docs/site/bun.lock and that CI pins
# (docs.yml Setup Bun). tests/ci/test-docs-site-bun-install.sh fails when the
# two differ.
#
# No `bun x bun@<pin>`: on the v12.0.0 release build (2026-12-13) it printed
# bunx's own three lines and then the pinned Bun exited 1 with no output, so
# the log never said why. bunx also hides a skipped `bun` postinstall: the
# placeholder bin has no shebang and bunx exits 127 with no output (measured in
# amazonlinux:2023 x64). The host Bun is used when it is the pin; otherwise npm
# installs the pin into a temp dir with its postinstall output visible.
pin=1.4.5
export ORK_BUN_PIN="$pin"

set +e
host=$(bun --version 2>&1)
host_exit=$?
set -e
[[ $host_exit -eq 0 ]] || host="unavailable (exit $host_exit: ${host:-no output})"
echo "vercel-install: host bun ${host}, pin ${pin}, $(uname -sm), node $(node --version 2>/dev/null || echo none)"

if [[ "$host" == "$pin" ]]; then
  export ORK_BUN=bun
else
  dir=$(mktemp -d)
  echo "vercel-install: host bun is not ${pin}; installing bun@${pin} with npm into ${dir}"
  if ! (cd "$dir" && npm install --no-save --no-audit --no-fund --loglevel=error "bun@${pin}"); then
    echo "vercel-install: npm install bun@${pin} failed; the npm output above says why" >&2
    exit 1
  fi
  export ORK_BUN="$dir/node_modules/.bin/bun"
fi
exec bash "$(dirname "${BASH_SOURCE[0]}")/install-deps.sh"
