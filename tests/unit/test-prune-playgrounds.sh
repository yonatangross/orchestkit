#!/usr/bin/env bash
# #5641: prune-playgrounds.sh apply must (1) open the removal PR after the push
# and (2) copy into an already-archived dir without nesting (docs/x/x).
# The two helpers are loaded from the script text, so this runs no git push.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="${ROOT}/scripts/prune-playgrounds.sh"
T="$(mktemp -d "${TMPDIR:-/tmp}/prune-test.XXXXXX")"
trap 'rm -rf "${T}"' EXIT

fail() { echo "FAIL: $1"; exit 1; }

# Load ARCHIVE_BRANCH and the two helpers only.
FUNCS="$(sed -n '/^ARCHIVE_BRANCH=/p;/^archive_copy() {/,/^}/p;/^open_removal_pr() {/,/^}/p' "${SCRIPT}")"
case "${FUNCS}" in *"archive_copy()"*"open_removal_pr()"*) ;; *) fail "helpers not found in script" ;; esac
eval "${FUNCS}"

# Fake gh: pr view fails (no PR yet), anything else is logged and prints a URL.
mkdir -p "${T}/bin"
cat > "${T}/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2" = "pr view" ]; then exit 1; fi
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

# 3. apply wires both in: main calls open_removal_pr after the push and the
# archive loop uses archive_copy, not a bare cp -R.
BODY="$(cat "${SCRIPT}")"
case "${BODY}" in *'archive_copy "docs/${name}"'*) ;; *) fail "apply does not use archive_copy" ;; esac
case "${BODY}" in *'cp -R "docs/'*) fail "apply still uses a bare cp -R" ;; esac
case "${BODY}" in *'open_removal_pr "${branch}" "${count}"'*) ;; *) fail "apply never calls open_removal_pr" ;; esac

echo "PASS: prune-playgrounds opens the removal PR and copies without nesting"
