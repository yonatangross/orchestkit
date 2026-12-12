#!/usr/bin/env bash
set -euo pipefail

# Vercel's image installs with "Bun 1" when it sees a bun.lock, not a fixed
# release. Run the Bun that wrote docs/site/bun.lock and that CI pins (1.4.5,
# docs.yml Setup Bun) through `bun x` (bunx; the pin Vercel documents in
# vercel.com/docs/package-managers). `bun x` works wherever bun does; a bare
# `bunx` shim is not on every machine. A copy of the CI pin:
# tests/ci/test-docs-site-bun-install.sh fails when the two differ.
export ORK_BUN="bun x bun@1.4.5"
exec bash "$(dirname "${BASH_SOURCE[0]}")/install-deps.sh"
