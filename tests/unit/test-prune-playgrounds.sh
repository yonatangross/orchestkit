#!/usr/bin/env bash
# #5641: prune-playgrounds.sh apply must (1) open the removal PR after the push
# and (2) copy into an already-archived dir without nesting (docs/x/x).
# The script is sourced for its helpers, so this runs no git push.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="${ROOT}/scripts/prune-playgrounds.sh"
T="$(mktemp -d "${TMPDIR:-/tmp}/prune-test.XXXXXX")"
trap 'rm -rf "${T}"' EXIT

fail() { echo "FAIL: $1"; exit 1; }

# The script only runs main when executed, so sourcing loads the helpers.
# shellcheck source=/dev/null
source "${SCRIPT}"

# Fake gh: pr view fails (no PR yet), anything else is logged and prints a URL.
mkdir -p "${T}/bin"
cat > "${T}/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2" = "pr view" ]; then exit 1; fi
if [ "$1 $2" = "pr list" ]; then printf '%s' "${GH_OPEN_PR:-}"; exit 0; fi
printf '%s\n' "$*" >> "${GH_LOG}"
echo "https://github.com/example/repo/pull/1"
EOF
chmod +x "${T}/bin/gh"
export GH_LOG="${T}/gh.log"
: > "${GH_LOG}"

# 1. archive_copy into an already-archived dir must not nest.
mkdir -p "${T}/src/x"
echo a > "${T}/src/x/index.html"
archive_copy "${T}/src/x" "${T}/dest/x"
archive_copy "${T}/src/x" "${T}/dest/x"
[ -f "${T}/dest/x/index.html" ] || fail "archive_copy did not copy the file"
[ ! -e "${T}/dest/x/x" ] || fail "archive_copy nested a copy (dest/x/x)"
# Control: the old form does nest, so the check above can fail.
cp -R "${T}/src/x" "${T}/dest/x"
[ -e "${T}/dest/x/x" ] || fail "control: plain cp -R no longer nests, test is vacuous"

# 2. open_removal_pr runs gh pr create against main from the prune branch.
OUT="$(PATH="${T}/bin:${PATH}" open_removal_pr chore/prune-playgrounds-1 3)"
case "${OUT}" in *"Opened removal PR: https://"*) ;; *) fail "log does not show the opened PR" ;; esac
case "$(cat "${GH_LOG}")" in *"pr create --base main --head chore/prune-playgrounds-1"*) ;; *) fail "gh pr create not run with base and head" ;; esac

# 2b. an open prune PR from an earlier run is found; none open gives empty.
[ -z "$(PATH="${T}/bin:${PATH}" find_open_prune_pr)" ] || fail "found a PR when none is open"
FOUND="$(GH_OPEN_PR=https://github.com/example/repo/pull/9 PATH="${T}/bin:${PATH}" find_open_prune_pr)"
[ "${FOUND}" = "https://github.com/example/repo/pull/9" ] || fail "open prune PR not returned"
# open_removal_pr on a branch that already has a PR must not create another.
cat > "${T}/bin/gh" <<'EOF2'
#!/usr/bin/env bash
if [ "$1 $2" = "pr view" ]; then echo https://github.com/example/repo/pull/9; exit 0; fi
printf '%s\n' "$*" >> "${GH_LOG}"
EOF2
: > "${GH_LOG}"
PATH="${T}/bin:${PATH}" open_removal_pr chore/prune-playgrounds-1 3 >/dev/null
[ ! -s "${GH_LOG}" ] || fail "pr create ran although a PR is already open"

# 3. apply wires both in: main calls open_removal_pr after the push and the
# archive loop uses archive_copy, not a bare cp -R.
BODY="$(cat "${SCRIPT}")"
case "${BODY}" in *'archive_copy "docs/${name}"'*) ;; *) fail "apply does not use archive_copy" ;; esac
case "${BODY}" in *'cp -R "docs/'*) fail "apply still uses a bare cp -R" ;; esac
case "${BODY}" in *'find_open_prune_pr)"'*) ;; *) fail "apply never checks for an open prune PR" ;; esac
case "${BODY}" in *'open_removal_pr "${branch}" "${count}"'*) ;; *) fail "apply never calls open_removal_pr" ;; esac

echo "PASS: prune-playgrounds opens the removal PR and copies without nesting"
