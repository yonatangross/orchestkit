#!/usr/bin/env bash
# check-model-pricing-tiers.mjs, pricing docs page source (the default since
# CC 2.1.351 ships its price catalog as bytecode). The page is unversioned, so
# the one recognised table shape is the contract: any other shape must exit 2,
# never 0. Paired probes: each fault arm edits a copy of the control page
# (fault present, non-zero) and the control passes (fault absent, 0).
# Fixtures are synthetic and committed under tests/fixtures/cc-probe-sdk/pricing/;
# no network.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$REPO_ROOT/tests/fixtures/cc-probe-sdk/pricing"

FIX="$(mktemp -d "${TMPDIR:-/tmp}/ork-cc-pricing-page.XXXXXX")"
cleanup() { rm -rf "$FIX"; }
trap cleanup EXIT

CHECK_FLAG="-""-check"

pass=0
fail=0
ok() { echo "  PASS: $1"; pass=$((pass + 1)); }
bad() { echo "  FAIL: $1"; fail=$((fail + 1)); }

# The script resolves the vocab relative to itself, so give it a private tree
# with the synthetic vocab.
TREE="$FIX/tree"
mkdir -p "$TREE/scripts/lib" "$TREE/src/hooks/src/lib"
cp "$REPO_ROOT/scripts/check-model-pricing-tiers.mjs" "$TREE/scripts/"
cp "$REPO_ROOT/scripts/lib/"*.mjs "$TREE/scripts/lib/"
cp "$FIXTURES/models.vocab.json" "$TREE/src/hooks/src/lib/models.vocab.json"

run() {
  local page="$1" out="$2"
  ( cd "$TREE" && CC_PRICING_DOC_FILE="$page" node scripts/check-model-pricing-tiers.mjs "$CHECK_FLAG" >"$out" 2>&1 )
}

expect() {
  local label="$1" want="$2" out="$3" pattern="$4" rc="$5"
  if [[ "$rc" -eq "$want" ]] && grep -qE "$pattern" "$out"; then
    ok "$label (exit $rc)"
  else
    bad "$label: exit $rc, want $want and /$pattern/"
    sed 's/^/      /' "$out"
  fi
}

replace_in() {
  local file="$1" from="$2" to="$3"
  node -e '
    const fs = require("fs");
    const [file, from, to] = process.argv.slice(1);
    const s = fs.readFileSync(file, "utf8");
    if (!s.includes(from)) { console.error("fixture edit missed: " + from); process.exit(9); }
    fs.writeFileSync(file, s.replace(from, to));
  ' "$file" "$from" "$to"
}

arm() {
  local label="$1" want="$2" pattern="$3" from="$4" to="$5"
  local page="$FIX/page-$RANDOM.md"
  cp "$FIXTURES/page.md" "$page"
  replace_in "$page" "$from" "$to"
  local rc=0
  run "$page" "$page.out" || rc=$?
  expect "$label" "$want" "$page.out" "$pattern" "$rc"
}

echo "check-model-pricing-tiers.mjs, pricing page source"

rc=0; run "$FIXTURES/page.md" "$FIX/control.out" || rc=$?
expect "control: page matches the vocab" 0 "$FIX/control.out" '^OK: .*\(2 compared\)' "$rc"
expect "control: later Haiku 5.5 row skipped, first row compared" 0 "$FIX/control.out" \
  'skipped later row for Claude Haiku 5.5' "$rc"
expect "control: a vocab model absent from the page is reported, not judged" 0 "$FIX/control.out" \
  'other-provider-model \| \(none\)' "$rc"

arm "a price differs from the vocab: DRIFT" 1 'DRIFT: .*input 4 vs 5' \
  "| Claude Opus 5.5 | \$4 / MTok" "| Claude Opus 5.5 | \$5 / MTok"
arm "the 5m cache write differs: DRIFT" 1 'cache_write 0.125 vs 0.15' \
  "| \$0.10 / MTok | \$0.125 / MTok" "| \$0.10 / MTok | \$0.15 / MTok"
arm "a model the display-name table does not know: UNMAPPED" 3 'UNMAPPED: .*Claude Opus 9' \
  "| Claude Mythos 5 (" "| Claude Opus 9 | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok |
| Claude Mythos 5 ("
arm "a renamed column: CANNOT-OBSERVE" 2 'CANNOT-OBSERVE: no table with the header' \
  "| 5m cache writes |" "| 5-minute cache writes |"
arm "an added column: CANNOT-OBSERVE" 2 'CANNOT-OBSERVE: no table with the header' \
  "| Output tokens |" "| Output tokens | Batch |"
arm "a price cell in another unit: CANNOT-OBSERVE" 2 'unrecognised price cell' \
  "| \$20 / MTok |" "| \$0.02 / KTok |"
arm "a row with a missing cell: CANNOT-OBSERVE" 2 'row has 5 cells' \
  " | \$20 / MTok |" " |"
arm "the header twice: CANNOT-OBSERVE" 2 'appears 2 times' \
  "## Another table" "| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 5.5 | \$4 / MTok | \$5 / MTok | \$8 / MTok | \$0.20 / MTok | \$20 / MTok |"
arm "a header with no rows: CANNOT-OBSERVE" 2 'has no rows' \
  "| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 5.5" "| :---- | :---- | :---- | :---- | :---- | :---- |

| Claude Opus 5.5"
arm "a mapped vocab model with no page row: CANNOT-OBSERVE" 2 \
  'CANNOT-OBSERVE: the page has no row for 1 model.*claude-opus-5-5' \
  "| Claude Opus 5.5 |" "| Claude Opus 4.1 |"

# ── Codex HOLD on 8a5a34c8: each arm pairs with the control above ─────────
# 1 (Must): a malformed row must not end the table silently and skip the rest.
arm "a row without its trailing pipe: CANNOT-OBSERVE" 2 'malformed table row' \
  "| \$50 / MTok |
| Claude Haiku 5.5 (for prompts up to" "| \$50 / MTok
| Claude Haiku 5.5 (for prompts up to"
arm "text running straight on from the table: CANNOT-OBSERVE" 2 'table is followed by' \
  "| \$2.50 / MTok |
" "| \$2.50 / MTok |
A sentence glued to the table.
"
# 4 (Should): duplicates only for the recognised prompt-size tiers, in order.
arm "a duplicated model row outside the prompt tiers: CANNOT-OBSERVE" 2 'appears twice' \
  "| Claude Mythos 5 (" "| Claude Opus 5.5 | \$9 / MTok | \$5 / MTok | \$8 / MTok | \$0.20 / MTok | \$20 / MTok |
| Claude Mythos 5 ("
arm "prompt tiers with different thresholds: CANNOT-OBSERVE" 2 'appears twice' \
  "(for prompts over 100,000 tokens)" "(for prompts over 200,000 tokens)"
arm "a page cut after its first price row: CANNOT-OBSERVE" 2 'has no row for 1 model.*claude-haiku-5-5' \
  "| Claude Mythos 5 (" "
| Claude Mythos 5 ("
arm "prompt tiers in the wrong order: CANNOT-OBSERVE" 2 'appears twice' \
  "(for prompts up to 100,000 tokens)" "(for prompts over 200,000 tokens)"

# 3 (Must): an unreadable page or vocab is CANNOT-OBSERVE (2), never exit 1,
# which the workflow labels DRIFT.
mkdir -p "$FIX/page-dir.md"
rc=0; run "$FIX/page-dir.md" "$FIX/page-dir.out" || rc=$?
expect "page path is a directory: CANNOT-OBSERVE" 2 "$FIX/page-dir.out" 'CANNOT-OBSERVE' "$rc"
mv "$TREE/src/hooks/src/lib/models.vocab.json" "$FIX/vocab.keep"
mkdir -p "$TREE/src/hooks/src/lib/models.vocab.json"
rc=0; run "$FIXTURES/page.md" "$FIX/vocab-dir.out" || rc=$?
expect "vocab path is a directory: CANNOT-OBSERVE" 2 "$FIX/vocab-dir.out" 'CANNOT-OBSERVE' "$rc"
rmdir "$TREE/src/hooks/src/lib/models.vocab.json"
mv "$FIX/vocab.keep" "$TREE/src/hooks/src/lib/models.vocab.json"

# Zero-compared also when the page has both rows but the vocab prices neither.
page="$FIXTURES/page.md"
printf '{ "pricing": { "other-provider-model": { "input_per_mtok": 1, "output_per_mtok": 2, "cache_read_per_mtok": 0.1, "cache_write_per_mtok": 1 } } }\n' \
  > "$TREE/src/hooks/src/lib/models.vocab.json"
rc=0; run "$page" "$FIX/novocab.out" || rc=$?
expect "vocab with no page model: CANNOT-OBSERVE" 2 "$FIX/novocab.out" 'Refusing to report OK from zero' "$rc"
cp "$FIXTURES/models.vocab.json" "$TREE/src/hooks/src/lib/models.vocab.json"

rc=0; run "$FIX/missing.md" "$FIX/missing.out" || rc=$?
expect "page file missing: CANNOT-OBSERVE" 2 "$FIX/missing.out" 'CC_PRICING_DOC_FILE is not a file' "$rc"

rc=0
( cd "$TREE" && CC_PROBE_SOURCE=guess node scripts/check-model-pricing-tiers.mjs "$CHECK_FLAG" >"$FIX/badsource.out" 2>&1 ) || rc=$?
expect "unknown evidence source: CANNOT-OBSERVE" 2 "$FIX/badsource.out" 'unknown evidence source' "$rc"

# Report mode prints findings without failing on them, but blind is never 0.
rc=0
( cd "$TREE" && CC_PRICING_DOC_FILE="$FIX/missing.md" node scripts/check-model-pricing-tiers.mjs >"$FIX/report.out" 2>&1 ) || rc=$?
expect "report mode on missing evidence: CANNOT-OBSERVE" 2 "$FIX/report.out" 'CANNOT-OBSERVE' "$rc"

printf '{ "pricing": {} }\n' > "$TREE/src/hooks/src/lib/models.vocab.json"
rc=0
( cd "$TREE" && CC_PRICING_DOC_FILE="$FIXTURES/page.md" node scripts/check-model-pricing-tiers.mjs >"$FIX/report-zero.out" 2>&1 ) || rc=$?
expect "report mode with zero comparisons: CANNOT-OBSERVE" 2 "$FIX/report-zero.out" 'zero comparisons' "$rc"
cp "$FIXTURES/models.vocab.json" "$TREE/src/hooks/src/lib/models.vocab.json"

cp "$FIXTURES/page.md" "$FIX/report-drift.md"
replace_in "$FIX/report-drift.md" "| Claude Opus 5.5 | \$4 / MTok" "| Claude Opus 5.5 | \$5 / MTok"
rc=0
( cd "$TREE" && CC_PRICING_DOC_FILE="$FIX/report-drift.md" node scripts/check-model-pricing-tiers.mjs >"$FIX/report-drift.out" 2>&1 ) || rc=$?
expect "report mode prints a drift it did read and exits 0" 0 "$FIX/report-drift.out" '^DRIFT: ' "$rc"

echo ""
echo "check-model-pricing-tiers pricing page: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
