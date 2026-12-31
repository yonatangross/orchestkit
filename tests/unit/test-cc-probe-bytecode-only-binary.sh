#!/usr/bin/env bash
# The CC contract probe went CANNOT-OBSERVE every day from 2026-12-11: the
# Claude Code binary now ships its CLI module as Bun bytecode with the source
# text stripped. The literal the binary check reads (pricing_tiers:{...}) no
# longer exists as text, only as string atoms. (The output-key probe that shared
# this test left with the hook code in 13.0.0.)
#
# check-model-pricing-tiers.mjs must:
#   1. still exit 2 (CANNOT-OBSERVE) on such a binary, never pass;
#   2. name the cause (a Bun bytecode module, source stripped), so the red run
#      is read as "needs a new evidence source", not "fix the regex";
#   3. not print that cause on a binary that has no bytecode banner;
#   4. still read a source-form binary even when a bytecode banner is present,
#      with DRIFT (1) and UNKNOWN-TIER (3) winning over the bytecode message
#      once at least one model was compared;
#   5. say which part was missing when only the tier table is
#      readable, and exit 2, not 0, when nothing in the vocab was compared.
#
# Every fixture below is synthetic text written for this test, shaped like the
# observed layout; no bytes are copied from the CC binary.
set -euo pipefail

# The bytecode messages belong to the binary evidence source, which is no
# longer the default.
export CC_PROBE_SOURCE=binary

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PRICING="$REPO_ROOT/scripts/check-model-pricing-tiers.mjs"
VOCAB="$REPO_ROOT/scripts/lib/models.vocab.json"

FIX="$(mktemp -d "${TMPDIR:-/tmp}/ork-cc-bytecode.XXXXXX")"
cleanup() { rm -rf "$FIX"; }
trap cleanup EXIT

CHECK_FLAG="-""-check"
REASON='Bun bytecode module'

pass=0
fail=0
ok() { echo "  PASS: $1"; pass=$((pass + 1)); }
bad() { echo "  FAIL: $1"; fail=$((fail + 1)); }

# A synthetic bytecode-only layout: a bytecode banner around an empty stub,
# prose strings that survive as constants, and names as a run of atoms with no
# object literal linking them.
write_bytecode_only() {
  local path="$1"
  {
    printf '// @bun @bytecode @bun-cjs\n'
    printf '(function(exports, require, module, __filename, __dirname) {\n;\n})\n'
    printf 'Output JSON with hookSpecificOutput containing a decision.\n'
    printf 'Hook-specific output for the Stop event. additionalContext is non-error feedback delivered to the model.\n'
    printf 'hookEventNamePreToolUsePostToolUseStopSubagentStop\n'
    printf 'pricing_tiers\n'
    printf 'tier_3_15haiku_45claude-sonnet-5-5first_partyprovider_idscache_write_5m\n'
  } > "$path"
}

# A synthetic layout with neither the literals nor a bytecode banner.
write_plain_empty() {
  local path="$1"
  {
    printf 'Output JSON with hookSpecificOutput containing a decision.\n'
    printf 'nothing structural here\n'
  } > "$path"
}

# check-model-pricing-tiers.mjs has no override; it reads the newest file in
# $HOME/.local/share/claude/versions first.
run_pricing() {
  local bin="$1" out="$2" home="$FIX/home-$RANDOM"
  mkdir -p "$home/.local/share/claude/versions"
  cp "$bin" "$home/.local/share/claude/versions/9.9.9"
  ( cd "$REPO_ROOT" && HOME="$home" PATH="/usr/bin:/bin:$(dirname "$(command -v node)")" \
      node "$PRICING" "$CHECK_FLAG" >"$out" 2>&1 )
}

write_bytecode_only "$FIX/bytecode-only"
write_plain_empty "$FIX/plain-empty"

echo "check-model-pricing-tiers.mjs"

rc=0; run_pricing "$FIX/bytecode-only" "$FIX/p1.out" || rc=$?
if [[ "$rc" -eq 2 ]] && grep -q "$REASON" "$FIX/p1.out"; then
  ok "bytecode-only binary: exit 2 and names the bytecode cause"
else
  bad "bytecode-only binary: want exit 2 + '$REASON', got rc=$rc"; sed 's/^/    /' "$FIX/p1.out"
fi

rc=0; run_pricing "$FIX/plain-empty" "$FIX/p2.out" || rc=$?
if [[ "$rc" -eq 2 ]] && ! grep -q "$REASON" "$FIX/p2.out"; then
  ok "no table and no banner: exit 2 without the bytecode cause"
else
  bad "no table and no banner: want exit 2 and no '$REASON', got rc=$rc"; sed 's/^/    /' "$FIX/p2.out"
fi

# Source-form pricing fixtures, all behind a bytecode banner so the banner is
# shown never to override a verdict the table can give. Tier numbers come from
# the first vocab row. Modes:
#   match    tier equals the vocab row            -> exit 0
#   drift    tier input is off by one             -> exit 1 (DRIFT)
#   unknown  one row matches, one names an undefined tier -> exit 3 (UNKNOWN-TIER)
#   onlyunknown  the only row names an undefined tier     -> exit 2, nothing compared
#   partial  tier table only, no catalog rows     -> exit 2, says the table WAS read
#   nomatch  catalog row id not in the vocab      -> exit 2, nothing compared
write_pricing_fixture() {
  local mode="$1" path="$2"
  node -e '
    const v = require(process.argv[1]);
    const mode = process.argv[2];
    const [[id, p], [second]] = Object.entries(v.pricing);
    const input = mode === "drift" ? p.input_per_mtok + 1 : p.input_per_mtok;
    const t = `tier_fixture:{input:${input},output:${p.output_per_mtok},cache_write_5m:${p.cache_write_per_mtok},cache_write_1h:1,cache_read:${p.cache_read_per_mtok},web_search:0.01}`;
    const rowId = mode === "nomatch" ? "claude-fixture-not-in-vocab" : id;
    const tier = mode === "onlyunknown" ? "tier_not_defined" : "tier_fixture";
    let out = "// @bun @bytecode\n" + `pricing_tiers:{${t}}}\n`;
    if (mode !== "partial") {
      out += `{id:"${rowId}",provider_ids:{first_party:"${rowId}"},pricing:"${tier}"}\n`;
    }
    if (mode === "unknown") {
      out += `{id:"${second}",provider_ids:{first_party:"${second}"},pricing:"tier_not_defined"}\n`;
    }
    process.stdout.write(out);
  ' "$VOCAB" "$mode" > "$path"
}

expect_pricing() {
  local mode="$1" want_rc="$2" want_text="$3" label="$4"
  local out="$FIX/p-$mode.out" rc=0
  LAST_OUT="$out"
  write_pricing_fixture "$mode" "$FIX/src-$mode"
  run_pricing "$FIX/src-$mode" "$out" || rc=$?
  if [[ "$rc" -eq "$want_rc" ]] && grep -qF -- "$want_text" "$out"; then
    ok "$label"
  else
    bad "$label: want exit $want_rc + '$want_text', got rc=$rc"; sed 's/^/    /' "$out"
  fi
}

LAST_OUT=""
expect_pricing match 0 '| ok |' "source-form table beside a bytecode banner: still parsed, exit 0"
out="$LAST_OUT"
grep -q "$REASON" "$out" && bad "matching fixture printed the bytecode cause" || ok "matching fixture: no bytecode cause"
expect_pricing drift 1 'DRIFT:' "banner + drifting table: DRIFT (exit 1) wins"
out="$LAST_OUT"
grep -q "$REASON" "$out" && bad "drift fixture printed the bytecode cause" || ok "drift fixture: no bytecode cause"
expect_pricing unknown 3 'UNKNOWN-TIER:' "banner + row naming an undefined tier: UNKNOWN-TIER (exit 3) wins"
out="$LAST_OUT"
grep -q "$REASON" "$out" && bad "unknown-tier fixture printed the bytecode cause" || ok "unknown-tier fixture: no bytecode cause"
expect_pricing onlyunknown 2 'Refusing to report OK from zero' "only row names an undefined tier: nothing compared, exit 2 over UNKNOWN-TIER"
home="$FIX/home-onlyunknown-report"
mkdir -p "$home/.local/share/claude/versions"
write_pricing_fixture onlyunknown "$home/.local/share/claude/versions/9.9.9"
rc=0
( cd "$REPO_ROOT" && HOME="$home" node "$PRICING" >"$FIX/p-onlyunknown-report.out" 2>&1 ) || rc=$?
if [[ "$rc" -eq 2 ]]; then ok "the same in report mode: exit 2"; else bad "only undefined tier in report mode: exit $rc, want 2"; fi
expect_pricing partial 2 'table was read (1 tier(s))' "banner + tier table, no catalog rows: exit 2, says the table was read"
out="$LAST_OUT"
partial_note='  The binary carries a Bun bytecode module ("// @bun @bytecode") and no source-form catalog rows.'
partial_rows='    model ids and the tier each row names exist only as string atoms, with no row tying them;'
if grep -qxF -- "$partial_note" "$out" && grep -qxF -- "$partial_rows" "$out" \
   && ! grep -q 'bytecode constants' "$out" && ! grep -q 'tier table' "$out"; then
  ok "partial fixture: explains only the missing rows (no tier-table or bytecode-constants claim)"
else
  bad "partial fixture: explanation must cover only the missing rows"; sed 's/^/    /' "$out"
fi
expect_pricing nomatch 2 'nothing was compared' "table + rows, no vocab model matched: exit 2, never OK"
out="$LAST_OUT"
grep -q '^OK:' "$out" && bad "nomatch fixture printed OK" || ok "nomatch fixture: no OK line"

echo
echo "cc-probe bytecode-only: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
