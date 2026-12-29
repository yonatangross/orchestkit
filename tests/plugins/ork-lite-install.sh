#!/usr/bin/env bash
# Offline integration test. The image needs Node, git and the Linux Claude CLI.
set -euo pipefail
cd "$(dirname "$0")/../.."
not_run() { echo "NOT RUN (all editions): $*" >&2; exit 77; }
command -v node >/dev/null || not_run "host Node unavailable"
command -v docker >/dev/null || not_run "Docker unavailable"
fixtures=$(mktemp -d "${TMPDIR:-/tmp}/ork.XXXXXX")
runner=""
cleanup() {
  local status=$?
  trap '' INT TERM HUP
  if [[ -n "$runner" ]]; then
    kill -TERM "$runner" 2>/dev/null || true
    wait "$runner" || true
  fi
  # A successful run already removed its container.
  if [[ "$status" != 0 && -s "$fixtures/cid" ]]; then
    node tests/fixtures/run-timed.mjs 30 "Lite container cleanup" docker rm -f "$(<"$fixtures/cid")" ||
      echo "WARNING: could not confirm removal of the edition container" >&2
  fi
  rm -rf "$fixtures"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
for version in 12.3.0 12.5.1; do
  mkdir "$fixtures/$version"
  git archive "v$version" plugins/ork | tar -x -C "$fixtures/$version" || not_run "missing v$version"
done
cp tests/ci/restricted-smoke/stub-anthropic-api.mjs .claude-plugin/marketplace.json tests/plugins/ork-lite-install.mjs "$fixtures/"
# The image runs as an unprivileged user with a different uid.
chmod -R a+rX "$fixtures"
set --
if [[ -n ${CC_LINUX_DIR:-} ]]; then set -- -v "$CC_LINUX_DIR:/cc:ro"; fi
# Multiple accounts each run several CLI calls with individual 60 second limits.
rc=0
node tests/fixtures/run-timed.mjs 2400 "Lite install and upgrade" docker run "$@" \
  --cidfile "$fixtures/cid" --rm --init --pull=never --network none --memory 2g --cpus 2 \
  -v "$fixtures:/fixtures:ro" -v "$PWD/plugins:/built:ro" \
  --entrypoint /bin/sh "${ORK_TEST_IMAGE:-ork-proof13:latest}" \
  -c 'export PATH="/cc:/opt/node/bin:$PATH"; exec node /fixtures/ork-lite-install.mjs' &
runner=$!
wait "$runner" || rc=$?
runner=""
case $rc in
  125|126|127) not_run "container or executable unavailable ($rc)" ;;
esac
exit "$rc"
