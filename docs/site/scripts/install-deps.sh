#!/usr/bin/env bash
# Install docs dependencies for CI, Vercel, and local contributors, with Bun from
# the frozen bun.lock. Auth failures use the local analytics stub, except in
# Vercel production. Restore the original manifest and lockfile on exit.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
backup=$(mktemp -d)
cp package.json bun.lock "$backup/"
cleanup() {
  cp "$backup/package.json" package.json
  cp "$backup/bun.lock" bun.lock
  rm -rf "$backup"
}
trap cleanup EXIT

# The Bun to run. vercel-install.sh sets it to a pinned `bun x bun@<version>`;
# CI and contributors use the bun on PATH. Word-split on purpose.
read -r -a BUN <<< "${ORK_BUN:-bun}"

set +e
"${BUN[@]}" install --frozen-lockfile 2>&1 | tee "$backup/install.log"
install_exit=${PIPESTATUS[0]}
set -e
if [[ $install_exit -eq 0 ]]; then
  echo "${GITHUB_ACTIONS:+::notice::}docs-install: @yonatan-hq/analytics installed from the private registry"
  exit 0
fi
# Bun reports a registry refusal as "GET <url> - 401"; npm-style wording is kept
# for a registry proxy that answers in it.
if grep -qE " - 401( |$)|401 Unauthorized|E401|unauthenticated" "$backup/install.log"; then
  # Production never ships the no-op stub: a dead NPM_TOKEN fails the build
  # here, by name, instead of deploying a site with analytics silently off.
  if [[ "${VERCEL_ENV:-}" == "production" ]]; then
    echo "docs-install: bun install hit 401 on @yonatan-hq/analytics in production; NPM_TOKEN is missing or dead, refusing the stub" >&2
    exit "$install_exit"
  fi
  echo "${GITHUB_ACTIONS:+::notice::}docs-install: bun install hit 401 on @yonatan-hq/analytics (exit $install_exit), swapping to the local stub"
  "${BUN[@]}" pm pkg set 'dependencies.@yonatan-hq/analytics=file:../stubs/analytics-stub'
  # Not frozen, and the lock is never deleted: Bun re-resolves the swapped entry
  # and keeps the other locked versions (measured 2026-12-11 on Bun 1.4.5: the
  # lock diff was that one entry and its workspace line; nothing re-checks it).
  # A fresh resolve floated fumadocs-ui past the locked version and broke every
  # prod build (TS2724, 2026-10-11 to 2026-10-14). The lock is restored on exit.
  "${BUN[@]}" install
  exit 0
fi
echo "docs-install: bun install failed with exit $install_exit for a reason other than auth" >&2
exit "$install_exit"
