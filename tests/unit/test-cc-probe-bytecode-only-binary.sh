#!/usr/bin/env bash
# The CC contract probe went CANNOT-OBSERVE every day from 2026-12-11: the
# Claude Code binary now ships its CLI module as Bun bytecode with the source
# text stripped. The literals both binary checks read (hookEventName:<f>("X")
# and pricing_tiers:{...}) no longer exist as text, only as string atoms.
#
# Both scripts must:
#   1. still exit 2 (CANNOT-OBSERVE) on such a binary, never pass;
#   2. name the cause (a Bun bytecode module, source stripped), so the red run
#      is read as "needs a new evidence source", not "fix the regex";
#   3. not print that cause on a binary that has no bytecode banner;
#   4. still read a source-form binary even when a bytecode banner is present,
#      with DRIFT (1) and UNKNOWN-TIER (3) winning over the bytecode message
#      once at least one model was compared;
#   5. (pricing) say which part was missing when only the tier table is
#      readable, and exit 2, not 0, when nothing in the vocab was compared.
#
# Every fixture below is synthetic text written for this test, shaped like the
# observed layout; no bytes are copied from the CC binary.
set -euo pipefail

# The bytecode messages belong to the binary evidence source, which is no
# longer the default for either script.
export CC_PROBE_SOURCE=binary

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DERIVE="$REPO_ROOT/scripts/derive-cc-output-keys.mjs"
PRICING="$REPO_ROOT/scripts/check-model-pricing-tiers.mjs"
VOCAB="$REPO_ROOT/src/hooks/src/lib/models.vocab.json"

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

run_derive() {
  local bin="$1" out="$2"
  ( cd "$REPO_ROOT" && HOME="$FIX/home-empty" CC_OUTPUT_KEYS_BINARY="$bin" \
      node "$DERIVE" "$CHECK_FLAG" >"$out" 2>&1 )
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

mkdir -p "$FIX/home-empty"
write_bytecode_only "$FIX/bytecode-only"
write_plain_empty "$FIX/plain-empty"

echo "derive-cc-output-keys.mjs"

rc=0; run_derive "$FIX/bytecode-only" "$FIX/d1.out" || rc=$?
if [[ "$rc" -eq 2 ]] && grep -q "$REASON" "$FIX/d1.out"; then
  ok "bytecode-only binary: exit 2 and names the bytecode cause"
else
  bad "bytecode-only binary: want exit 2 + '$REASON', got rc=$rc"; sed 's/^/    /' "$FIX/d1.out"
fi

rc=0; run_derive "$FIX/plain-empty" "$FIX/d2.out" || rc=$?
if [[ "$rc" -eq 2 ]] && ! grep -q "$REASON" "$FIX/d2.out"; then
  ok "no literals and no banner: exit 2 without the bytecode cause"
else
  bad "no literals and no banner: want exit 2 and no '$REASON', got rc=$rc"; sed 's/^/    /' "$FIX/d2.out"
fi

# Source-form derive fixture behind a bytecode banner, built from the
# committed generated module (same shape as the control in
# test-derive-cc-output-keys-hook-event-name.sh). "clean" corroborates every
# asserted event and must exit 0; "unreviewed" drops one hookEventName literal
# so the generated set asserts an event the binary does not name: exit 3.
# Neither may print the bytecode note, which belongs to the found-nothing path.
write_derive_fixture() {
  local mode="$1" path="$2"
  {
    printf '// @bun @bytecode\n'
    printf 'hookSpecificOutput fixture binary\n'
    node -e '
      import(process.argv[1]).then((m) => {
        const acSchema = m.ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED instanceof Set ? m.ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED : new Set();
        const henReviewed = m.HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS instanceof Set ? m.HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS : new Set();
        for (const e of m.EVENTS_WITH_ADDITIONAL_CONTEXT) {
          if (acSchema.has(e)) continue;
          console.log(`Hook-specific output for the ${e} event. additionalContext is non-error feedback delivered to the model.`);
        }
        if (m.EVENTS_WITH_ADDITIONAL_CONTEXT.has("PostToolBatch")) {
          console.log("Return additionalContext via hookSpecificOutput to inject context once for the whole batch.");
        }
        const plain = [...m.EVENTS_WITH_HOOK_EVENT_NAME].filter((e) => !henReviewed.has(e) && !acSchema.has(e));
        const dropped = process.argv[2] === "unreviewed" ? plain[0] : null;
        for (const e of m.EVENTS_WITH_HOOK_EVENT_NAME) {
          if (henReviewed.has(e) || e === dropped) continue;
          const ac = acSchema.has(e) ? ",additionalContext:o().optional()" : "";
          console.log(`({hookEventName:A("${e}")${ac}})`);
        }
        if (dropped) console.error(dropped);
      });
    ' "$REPO_ROOT/src/hooks/bin/cc-output-keys.generated.mjs" "$mode" 2>"$path.dropped"
  } > "$path"
}

write_derive_fixture clean "$FIX/derive-clean"
rc=0; run_derive "$FIX/derive-clean" "$FIX/d3.out" || rc=$?
if [[ "$rc" -eq 0 ]] && ! grep -q "$REASON" "$FIX/d3.out"; then
  ok "banner + full source-form schema: exit 0, no bytecode cause"
else
  bad "banner + full source-form schema: want exit 0 and no '$REASON', got rc=$rc"; sed 's/^/    /' "$FIX/d3.out"
fi

write_derive_fixture unreviewed "$FIX/derive-unreviewed"
dropped="$(cat "$FIX/derive-unreviewed.dropped")"
rc=0; run_derive "$FIX/derive-unreviewed" "$FIX/d4.out" || rc=$?
if [[ "$rc" -eq 3 ]] && [[ -n "$dropped" ]] && grep -q "^  ${dropped}\$" "$FIX/d4.out" && ! grep -q "$REASON" "$FIX/d4.out"; then
  ok "banner + schema missing one asserted event ($dropped): UNREVIEWED (exit 3) wins, no bytecode cause"
else
  bad "banner + schema missing one asserted event: want exit 3 naming '$dropped' and no '$REASON', got rc=$rc"; sed 's/^/    /' "$FIX/d4.out"
fi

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

# Report mode is not a way round rule 1: blind is exit 2 there too.
rc=0
( cd "$REPO_ROOT" && HOME="$FIX/home-empty" CC_OUTPUT_KEYS_BINARY="$FIX/bytecode-only" \
    node "$DERIVE" >"$FIX/report-blind.out" 2>&1 ) || rc=$?
if [[ "$rc" -eq 2 ]] && grep -q "$REASON" "$FIX/report-blind.out"; then
  ok "derive report mode on a bytecode-only binary exits 2"
else
  bad "derive report mode exited $rc (want 2)"
fi

# Report mode still compares: it prints the finding and does not fail on it.
printf '%s\n' 'hookSpecificOutput fixture' '({hookEventName:R("PlantedEvent")})' > "$FIX/planted"
rc=0
( cd "$REPO_ROOT" && HOME="$FIX/home-empty" CC_OUTPUT_KEYS_BINARY="$FIX/planted" \
    node "$DERIVE" >"$FIX/report-planted.out" 2>&1 ) || rc=$?
if [[ "$rc" -eq 0 ]] && grep -q '^DRIFT \[EVENTS_WITH_HOOK_EVENT_NAME' "$FIX/report-planted.out" && grep -qx '  PlantedEvent' "$FIX/report-planted.out" && ! grep -q '^OK:' "$FIX/report-planted.out"; then
  ok "derive report mode on a readable binary prints DRIFT and exits 0"
else
  bad "derive report mode on a planted event: exit $rc, want 0 with a DRIFT line"; sed 's/^/    /' "$FIX/report-planted.out"
fi

echo
echo "cc-probe bytecode-only: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
