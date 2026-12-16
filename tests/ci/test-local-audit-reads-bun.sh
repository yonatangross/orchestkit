#!/usr/bin/env bash
# Test: the local audit (security suite and pre-push hook, both through
# tests/security/test-npm-audit.sh) scans bun.lock trees.
#
# npm audit reads package-lock.json only. When a tree moves to bun.lock this
# file has to run the OSV scan too, or a high advisory in that tree passes both
# local paths while CI fails. The scan itself is tested elsewhere
# (tests/ci/fault-arms/osv-bun-locks.sh); here a stub stands in for it, and this
# pins that it is run, in both modes, and that its failure is the audit's.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-local-audit.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
FAILED=0

# make_repo <dir> <with bun.lock: yes|no> <with a root package-lock.json: yes|no>
make_repo() {
    local r="$1" bun="$2" npm="$3"
    mkdir -p "$r/tests/security" "$r/tests/fixtures" "$r/.github/scripts" "$r/orchestkit-demos"
    cp "$REPO_ROOT/tests/security/test-npm-audit.sh" "$r/tests/security/"
    cp "$REPO_ROOT/tests/fixtures/test-helpers.sh" "$r/tests/fixtures/"
    cp "$REPO_ROOT/.github/scripts/audit-gate.sh" "$REPO_ROOT/.github/scripts/npm-audit-with-retry.sh" \
        "$REPO_ROOT/.github/scripts/audit-whole-tree.sh" "$REPO_ROOT/.github/scripts/install-osv-scanner.sh" \
        "$r/.github/scripts/"
    cat > "$r/.github/scripts/osv-bun-locks.sh" <<'STUB'
#!/usr/bin/env bash
echo "osv-stub $*" >> "${OSV_STUB_LOG:?}"
# Run the scanner the caller chose, so a test can see which binary that was.
"${ORK_OSV_SCANNER:?}" > /dev/null 2>&1 || true
exit "${OSV_STUB_RC:-0}"
STUB
    printf '{"name":"f","version":"0.0.0"}\n' > "$r/package.json"
    if [[ "$npm" == yes ]]; then
        printf '{"name":"f","version":"0.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"f"},"node_modules/safe":{"version":"1.0.0"}}}\n' > "$r/package-lock.json"
    fi
    if [[ "$bun" == yes ]]; then printf '{}\n' > "$r/orchestkit-demos/bun.lock"; fi
    printf '#!/usr/bin/env bash\necho %s\n' "'{\"vulnerabilities\":{},\"metadata\":{\"vulnerabilities\":{\"info\":0,\"low\":0,\"moderate\":0,\"high\":0,\"critical\":0,\"total\":0},\"dependencies\":{\"total\":1}}}'" > "$r/npm-stub.sh"
    git -C "$r" init -q
    git -C "$r" add -A
    git -C "$r" -c user.email=t@t -c user.name=t -c commit.gpgsign=false commit -qm base
}

# audit <repo> <whole|change> <scan rc>: exit status of the local audit there.
audit() {
    local r="$1" mode="$2" scan_rc="$3" rc=0
    local -a env_args=(ORK_AUDIT_WRAPPER="$r/npm-stub.sh" ORK_OSV_SCANNER=true OSV_STUB_LOG="$r/osv.log" OSV_STUB_RC="$scan_rc")
    [[ "$mode" == change ]] && env_args+=(ORK_AUDIT_MODE=change ORK_AUDIT_BASE=HEAD)
    : > "$r/osv.log"
    ( cd "$r" && env -u GITHUB_EVENT_NAME -u GITHUB_BASE_REF -u ORK_AUDIT_MODE -u ORK_AUDIT_BASE -u NPM_AUDIT_LEVEL \
        "${env_args[@]}" bash tests/security/test-npm-audit.sh > "$r/out.log" 2>&1 ) || rc=$?
    echo "$rc"
}

check() { if [[ "$2" == "$3" ]]; then echo "  PASS: $1"; else echo "  FAIL: $1 (wanted $3, got $2)"; FAILED=1; fi; }
scans() { grep -c '^osv-stub ' "$1/osv.log" || true; }

echo "=== local audit reads bun.lock ==="
make_repo "$TMP/bun" yes no
make_repo "$TMP/nobun" no yes
make_repo "$TMP/nolock" no no
for mode in whole change; do
    check "$mode: clean scan passes"            "$(audit "$TMP/bun" "$mode" 0)" 0
    check "$mode: the scan ran once"            "$(scans "$TMP/bun")" 1
    rc="$(audit "$TMP/bun" "$mode" 1)"
    check "$mode: an advisory fails the audit"  "$([[ "$rc" != 0 ]] && echo red || echo green)" red
    rc="$(audit "$TMP/bun" "$mode" 2)"
    check "$mode: cannot audit is not a pass"   "$([[ "$rc" != 0 ]] && echo red || echo green)" red
    # An npm tree that comes back is found from git and judged, in both modes.
    check "$mode: an npm tree alone is judged"  "$(audit "$TMP/nobun" "$mode" 1)" 0
    [[ "$mode" == change ]] || check "$mode: ...by npm audit" "$(grep -c 'root: 0 findings' "$TMP/nobun/out.log" || true)" 1
    check "$mode: no bun.lock, no scan"         "$(scans "$TMP/nobun")" 0
    rc="$(audit "$TMP/nolock" "$mode" 0)"
    check "$mode: no lockfile at all is not a pass" "$([[ "$rc" != 0 ]] && echo red || echo green)" red
    check "$mode: ...and says nothing was audited" "$(grep -c 'nothing to audit: failing closed' "$TMP/nolock/out.log" || true)" 1
done
rm "$TMP/bun/.github/scripts/osv-bun-locks.sh"
rc="$(audit "$TMP/bun" change 0)"
check "a missing scan script with a bun.lock tracked fails" "$([[ "$rc" != 0 ]] && echo red || echo green)" red


# No git metadata: the tracked locks cannot be listed, and that is not "no locks".
# The scan would be clean here (stub exit 0), so only the missing listing can fail it.
cp -R "$TMP/bun" "$TMP/nogit"
rm -rf "$TMP/nogit/.git"
cp "$TMP/nobun/.github/scripts/osv-bun-locks.sh" "$TMP/nogit/.github/scripts/"
rc="$(GIT_CEILING_DIRECTORIES="$TMP" audit "$TMP/nogit" whole 0)"
check "no git metadata fails the audit"        "$([[ "$rc" != 0 ]] && echo red || echo green)" red
check "no git metadata names the cause"        "$(grep -c 'cannot list the tracked bun.lock files' "$TMP/nogit/out.log" || true)" 1

# No scanner on PATH: a binary already sitting at the old predictable fallback
# path must never run. The download is pointed at a missing file, so the fresh
# private install fails and the audit must fail with it.
make_repo "$TMP/plant" yes no
PLANT_TMP="$TMP/shared-tmp"
mkdir -p "$PLANT_TMP/osv-scanner-bin" "$TMP/pathbin"
printf '#!/usr/bin/env bash\ntouch "%s/PLANTED_RAN"\n' "$TMP" > "$PLANT_TMP/osv-scanner-bin/osv-scanner"
chmod 755 "$PLANT_TMP/osv-scanner-bin/osv-scanner"
for tool in jq git; do ln -sf "$(command -v "$tool")" "$TMP/pathbin/$tool"; done
rc=0
( cd "$TMP/plant" && env -u GITHUB_EVENT_NAME -u GITHUB_BASE_REF -u ORK_AUDIT_MODE -u ORK_AUDIT_BASE -u NPM_AUDIT_LEVEL \
    -u ORK_OSV_SCANNER -u RUNNER_TEMP -u GITHUB_PATH PATH="$TMP/pathbin:/usr/bin:/bin" TMPDIR="$PLANT_TMP" \
    ORK_AUDIT_WRAPPER="$TMP/plant/npm-stub.sh" OSV_STUB_LOG="$TMP/plant/osv.log" OSV_STUB_RC=0 \
    ORK_OSV_DOWNLOAD_URL="file://$TMP/no-such-release" \
    bash tests/security/test-npm-audit.sh > "$TMP/plant/out.log" 2>&1 ) || rc=$?
check "a planted fallback binary is not run"   "$([[ -e "$TMP/PLANTED_RAN" ]] && echo ran || echo not-run)" not-run
check "a failed private install fails"         "$([[ "$rc" != 0 ]] && echo red || echo green)" red
check "the private install dir is removed"     "$(find "$PLANT_TMP" -maxdepth 1 -name 'osv-scanner-bin.*' | wc -l | tr -d ' ')" 0

# Model a successful install without a download. Like the real installer,
# publish the directory if asked. The scanner should still see the caller's path file.
cat > "$TMP/plant/.github/scripts/install-osv-scanner.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ -n "${GITHUB_PATH:-}" ]]; then echo "$1" >> "$GITHUB_PATH"; fi
printf '%s\n' '#!/usr/bin/env bash' 'echo "${GITHUB_PATH:-}" > scanner-path' > "$1/osv-scanner"
chmod +x "$1/osv-scanner"
STUB
echo earlier-step > "$TMP/github-path"
rc=0
( cd "$TMP/plant" && env -u GITHUB_EVENT_NAME -u GITHUB_BASE_REF -u ORK_AUDIT_MODE -u ORK_AUDIT_BASE -u NPM_AUDIT_LEVEL \
    -u ORK_OSV_SCANNER PATH="$TMP/pathbin:/usr/bin:/bin" RUNNER_TEMP="$PLANT_TMP" GITHUB_PATH="$TMP/github-path" \
    OSV_STUB_LOG="$TMP/plant/osv.log" OSV_STUB_RC=0 \
    bash tests/security/test-npm-audit.sh > "$TMP/plant/out.log" 2>&1 ) || rc=$?
check "a temporary scanner can run" "$rc" 0
check "the installer leaves the Actions path file intact" "$(cat "$TMP/github-path")" earlier-step
check "the scanner inherits GITHUB_PATH" "$(cat "$TMP/plant/scanner-path")" "$TMP/github-path"
check "the temporary scanner is removed after success" "$(find "$PLANT_TMP" -maxdepth 1 -name 'osv-scanner-bin.*' | wc -l | tr -d ' ')" 0

exit "$FAILED"
