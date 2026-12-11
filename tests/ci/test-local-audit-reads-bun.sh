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

# make_repo <dir> <with bun.lock: yes|no>
make_repo() {
    local r="$1" bun="$2"
    mkdir -p "$r/tests/security" "$r/tests/fixtures" "$r/.github/scripts" "$r/docs/site" "$r/orchestkit-demos"
    cp "$REPO_ROOT/tests/security/test-npm-audit.sh" "$r/tests/security/"
    cp "$REPO_ROOT/tests/fixtures/test-helpers.sh" "$r/tests/fixtures/"
    cp "$REPO_ROOT/.github/scripts/audit-gate.sh" "$REPO_ROOT/.github/scripts/npm-audit-with-retry.sh" \
        "$REPO_ROOT/.github/scripts/audit-whole-tree.sh" "$r/.github/scripts/"
    cat > "$r/.github/scripts/osv-bun-locks.sh" <<'STUB'
#!/usr/bin/env bash
echo "osv-stub $*" >> "${OSV_STUB_LOG:?}"
exit "${OSV_STUB_RC:-0}"
STUB
    local d
    for d in "$r" "$r/docs/site"; do
        printf '{"name":"f","version":"0.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"f"},"node_modules/safe":{"version":"1.0.0"}}}\n' > "$d/package-lock.json"
        printf '{"name":"f","version":"0.0.0"}\n' > "$d/package.json"
    done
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
make_repo "$TMP/bun" yes
make_repo "$TMP/nobun" no
for mode in whole change; do
    check "$mode: clean scan passes"            "$(audit "$TMP/bun" "$mode" 0)" 0
    check "$mode: the scan ran once"            "$(scans "$TMP/bun")" 1
    rc="$(audit "$TMP/bun" "$mode" 1)"
    check "$mode: an advisory fails the audit"  "$([[ "$rc" != 0 ]] && echo red || echo green)" red
    rc="$(audit "$TMP/bun" "$mode" 2)"
    check "$mode: cannot audit is not a pass"   "$([[ "$rc" != 0 ]] && echo red || echo green)" red
    check "$mode: no bun.lock, still passes"    "$(audit "$TMP/nobun" "$mode" 1)" 0
    check "$mode: no bun.lock, no scan"         "$(scans "$TMP/nobun")" 0
done
rm "$TMP/bun/.github/scripts/osv-bun-locks.sh"
rc="$(audit "$TMP/bun" change 0)"
check "a missing scan script with a bun.lock tracked fails" "$([[ "$rc" != 0 ]] && echo red || echo green)" red

exit "$FAILED"
