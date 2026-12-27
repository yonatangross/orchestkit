#!/usr/bin/env bash
# Requires a local image with Node, git and the Linux Claude CLI on PATH.
set -euo pipefail
cd "$(dirname "$0")/../.."
fixtures=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")
trap 'rm -rf "$fixtures"' EXIT
for version in 12.3.0 12.5.0; do
  mkdir "$fixtures/$version"
  git archive "v$version" plugins/ork | tar -x -C "$fixtures/$version"
done
cp tests/ci/restricted-smoke/stub-anthropic-api.mjs .claude-plugin/marketplace.json tests/plugins/ork-lite-install.mjs "$fixtures/"
set --
if [[ -n ${CC_LINUX_DIR:-} ]]; then set -- -v "$CC_LINUX_DIR:/cc:ro"; fi
docker run "$@" --rm --pull=never --network none --memory 2g --cpus 2 \
  -v "$fixtures:/fixtures:ro" -v "$PWD/plugins:/built:ro" \
  --entrypoint node "${ORK_TEST_IMAGE:-ork-proof13:latest}" /fixtures/ork-lite-install.mjs
