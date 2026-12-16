#!/usr/bin/env bash
# Decide whether an existing src/hooks/dist may be packaged as it is.
#
# build-plugins.sh calls this when src/hooks/node_modules is missing, so it cannot rebuild
# the bundles. Checking two file names let a dist without skill.mjs through while the
# build printed BUILD COMPLETE. Two checks instead:
#   1. The bundle names come from src/hooks/bundles.json (scripts/ci/hook-bundle-names.sh,
#      the file esbuild.config.mjs builds from). A dist with none of them fails. A missing
#      name is reported, and accepted only if check 2 passes.
#   2. src/hooks/scripts/check-committed-bundles.mjs runs on src/hooks: every handler
#      hooks.json and the skills register must load from the bundle the runner picks, and
#      bundles that may hold one hook must carry one build id. A dist built before the
#      review gate got its own skill.mjs still passes: its pretool.mjs carries the gate.
#
# Usage: check-hooks-dist.sh <repo-root>
# Tested by tests/ci/test-check-hooks-dist.sh.
set -euo pipefail

root="${1:?usage: check-hooks-dist.sh <repo-root>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
hooks_dir="${root}/src/hooks"
dist="${hooks_dir}/dist"

names="$(bash "${here}/hook-bundle-names.sh" --dir "${root}")" || {
  echo "check-hooks-dist: cannot read the bundle names from ${hooks_dir}/bundles.json" >&2
  exit 1
}

present=0
missing=()
# Names match [A-Za-z0-9_-]+ (hook-bundle-names.sh rejects anything else), so word splitting is safe.
# shellcheck disable=SC2086
for name in ${names}; do
  if [[ -f "${dist}/${name}.mjs" ]]; then
    present=$((present + 1))
  else
    missing+=("${name}")
  fi
done

if [[ "${present}" -eq 0 ]]; then
  echo "check-hooks-dist: ${dist} holds none of the bundles in bundles.json" >&2
  exit 1
fi
if [[ "${#missing[@]}" -gt 0 ]]; then
  echo "check-hooks-dist: not in ${dist}: ${missing[*]} (accepted only if an older bundle still carries their handlers)" >&2
fi

node "${here}/../../src/hooks/scripts/check-committed-bundles.mjs" "${hooks_dir}" || {
  echo "check-hooks-dist: ${dist} does not match the handlers hooks.json and the skills register" >&2
  exit 1
}
