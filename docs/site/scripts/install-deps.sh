#!/usr/bin/env bash
# Install docs dependencies for CI, Vercel, and local contributors, with Bun from
# the frozen bun.lock. Restore the original manifest and lockfile on exit.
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

# The Bun to run. vercel-install.sh selects the pinned executable.
# CI and contributors use the bun on PATH. Word-split on purpose.
read -r -a BUN <<< "${ORK_BUN:-bun}"

# Start the Bun once before installing, so a binary that cannot run (a skipped
# postinstall, a wrong platform build) is named as that, with its own output,
# instead of surfacing as a bare install exit code. ORK_BUN_PIN (set by
# vercel-install.sh) must match the version it reports.
set +e
bun_version=$("${BUN[@]}" --version 2>&1)
bun_exit=$?
set -e
if [[ $bun_exit -ne 0 ]]; then
  echo "docs-install: '${BUN[*]} --version' exited ${bun_exit} before any install ran; its output: ${bun_version:-<none>}" >&2
  exit 1
fi
if [[ -n "${ORK_BUN_PIN:-}" && "$bun_version" != "$ORK_BUN_PIN" ]]; then
  echo "docs-install: '${BUN[*]}' is Bun ${bun_version}, the pin is ${ORK_BUN_PIN}; refusing to install with another release" >&2
  exit 1
fi
echo "docs-install: installing with Bun ${bun_version} (${BUN[*]})"

set +e
"${BUN[@]}" install --frozen-lockfile 2>&1 | tee "$backup/install.log"
install_exit=${PIPESTATUS[0]}
set -e
if [[ $install_exit -eq 0 ]]; then
  echo "${GITHUB_ACTIONS:+::notice::}docs-install: @yonatan-hq/analytics installed from the private registry"
  exit 0
fi

allow_stub() {
  [[ "${NODE_ENV:-}" != production && "${VERCEL_TARGET_ENV:-}" != production ]] || return 1
  case "${VERCEL_ENV:-}" in
    preview|development) return 0 ;;
    "") # A missing deployment label alone does not identify a local build.
      [[ -z "${VERCEL:-}${VERCEL_TARGET_ENV:-}" ]] || return 1
      [[ "${GITHUB_ACTIONS:-}" == true || ( -z "${CI:-}" && "${ORK_DOCS_LOCAL:-}" == 1 ) ]] ;;
    *) return 1 ;;
  esac
}

# Match the locked tarball and HTTP status together on Bun's GET line.
if grep -Eq '^error: GET https://npm\.pkg\.github\.com/download/@yonatan-hq/analytics/[^[:space:]]+ - 401([[:space:]]|$)' "$backup/install.log"; then
  if ! allow_stub; then
    echo "docs-install: @yonatan-hq/analytics returned 401 in a production or unidentified build. Check NPM_TOKEN. Refusing the stub." >&2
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
if [[ ! -s "$backup/install.log" ]]; then
  echo "docs-install: Bun ${bun_version} (${BUN[*]}) printed nothing before exiting ${install_exit}" >&2
fi
echo "docs-install: bun install failed with exit $install_exit without a private analytics 401" >&2
exit "$install_exit"
