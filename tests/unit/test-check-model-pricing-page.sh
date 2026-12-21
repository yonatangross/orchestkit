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

# MODE="" runs report mode instead of check mode.
MODE="$CHECK_FLAG"
run() {
  local page="$1" out="$2"
  ( cd "$TREE" && CC_PRICING_DOC_FILE="$page" node scripts/check-model-pricing-tiers.mjs ${MODE:+"$MODE"} >"$out" 2>&1 )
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
  # A refused row is refused in report mode too.
  if [[ "$pattern" == "price row outside the table" ]]; then
    rc=0
    MODE="" run "$page" "$page.report" || rc=$?
    expect "$label (report mode)" "$want" "$page.report" "$pattern" "$rc"
  fi
}

echo "check-model-pricing-tiers.mjs, pricing page source"

rc=0; run "$FIXTURES/page.md" "$FIX/control.out" || rc=$?
expect "control: page matches the vocab" 0 "$FIX/control.out" '^OK: .*\(4 compared\)' "$rc"
expect "control: later Haiku 5.5 row skipped, first row compared" 0 "$FIX/control.out" \
  'skipped later row for Claude Haiku 5.5' "$rc"
expect "control: a vocab model absent from the page is reported, not judged" 0 "$FIX/control.out" \
  'gemini-3.8-flash \| \(none\) \| reviewed: not priced on this page' "$rc"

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
sed '/^| Claude Sonnet 5.6 |/q' "$FIXTURES/page.md" > "$FIX/cut.md"
rc=0; run "$FIX/cut.md" "$FIX/cut.out" || rc=$?
expect "a page cut after its first price row: CANNOT-OBSERVE" 2 "$FIX/cut.out" \
  'has no row for 1 model.*claude-haiku-5-5' "$rc"
arm "prompt tiers in the wrong order: CANNOT-OBSERVE" 2 'over-threshold row with no base row' \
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

# ── Review of 0d7abb22 ─────────────────────────────────────────────────────
# with_vocab <label> <want> <pattern> <flag or ""> <js edit of `pricing`>: the
# control page against an edited vocab.
with_vocab() {
  local label="$1" want="$2" pattern="$3" flag="$4" edit="$5"
  local vocab="$TREE/src/hooks/src/lib/models.vocab.json" out="$FIX/vocab-$RANDOM.out"
  node -e '
    const fs = require("fs");
    const v = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    new Function("pricing", process.argv[2])(v.pricing);
    fs.writeFileSync(process.argv[1], JSON.stringify(v));
  ' "$vocab" "$edit"
  local rc=0
  ( cd "$TREE" && CC_PRICING_DOC_FILE="$FIXTURES/page.md" node scripts/check-model-pricing-tiers.mjs ${flag:+"$flag"} >"$out" 2>&1 ) || rc=$?
  expect "$label" "$want" "$out" "$pattern" "$rc"
  cp "$FIXTURES/models.vocab.json" "$vocab"
}
ADD_FUTURE='pricing["claude-future-model"] = pricing["claude-opus-5-5"];'
# 1 (Must): a vocab model nothing can verify is CANNOT-OBSERVE in both modes,
# unless it is on the reviewed list (gemini-3.8-flash, in the control).
with_vocab "a vocab model with no row and no mapping: CANNOT-OBSERVE" 2 \
  'CANNOT-OBSERVE: no evidence for 1 vocab model.*claude-future-model' "$CHECK_FLAG" "$ADD_FUTURE"
with_vocab "the same in report mode: CANNOT-OBSERVE" 2 \
  'CANNOT-OBSERVE: no evidence for 1 vocab model.*claude-future-model' "" "$ADD_FUTURE"
with_vocab "another provider's model needs its own review: CANNOT-OBSERVE" 2 \
  'CANNOT-OBSERVE: no evidence for 1 vocab model.*gemini-9' "$CHECK_FLAG" 'pricing["gemini-9"] = pricing["gemini-3.8-flash"];'
with_vocab "a reviewed entry the vocab no longer prices: passes, reported STALE" 0 \
  '^STALE: .*gemini-3.8-flash' "$CHECK_FLAG" 'delete pricing["gemini-3.8-flash"];'
# 2 (Should): a mapped model on the page the vocab does not price.
with_vocab "a mapped page model with no vocab price: UNPRICED" 3 \
  '^UNPRICED: .*claude-haiku-5-5' "$CHECK_FLAG" 'delete pricing["claude-haiku-5-5"];'

# The reviewed list never excuses a model the name table maps: listing one and
# cutting its row is still CANNOT-OBSERVE, and listing one the page covers is STALE.
LIB="$TREE/scripts/lib/claude-pricing-page.mjs"
cp "$LIB" "$FIX/lib.keep"
replace_in "$LIB" "  ['gemini-3.8-flash'," "  ['claude-haiku-5-5', 'x'],
  ['gemini-3.8-flash',"
rc=0; run "$FIX/cut.md" "$FIX/listed-cut.out" || rc=$?
expect "a mapped model on the reviewed list with its row cut: CANNOT-OBSERVE" 2 "$FIX/listed-cut.out" \
  'has no row for 1 model.*claude-haiku-5-5' "$rc"
rc=0; run "$FIXTURES/page.md" "$FIX/listed-covered.out" || rc=$?
expect "a reviewed entry the page now covers: passes, reported STALE" 0 "$FIX/listed-covered.out" \
  '^STALE: .*claude-haiku-5-5' "$rc"
cp "$FIX/lib.keep" "$LIB"

# 3 (Nit): a name from the page is printed escaped, so a carriage return in it
# cannot start a line of its own in the log.
CR="$(printf '\r')"
arm "an unknown name holding a carriage return: UNMAPPED, printed escaped" 3 'Claude Opus 9.r::warning::x' \
  "| Claude Mythos 5 (" "| Claude Opus 9${CR}::warning::x | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok |
| Claude Mythos 5 ("
if grep -l "$CR" "$FIX"/page-*.out >/dev/null 2>&1; then
  bad "a raw carriage return from the page reached the output"
else
  ok "no raw carriage return from the page reaches the output"
fi

# 4 (Nit): only the final note is cut from a name.
arm "text between two notes stays in the name: UNMAPPED" 3 'UNMAPPED: .*Claude Mythos 5 .a. Fast mode' \
  "| Claude Mythos 5 (" "| Claude Mythos 5 (a) Fast mode ("
arm "two notes in a row: only the last is cut: UNMAPPED" 3 'UNMAPPED: .*Claude Mythos 5 .a.' \
  "| Claude Mythos 5 (" "| Claude Mythos 5 (a) ("
arm "a renamed row: CANNOT-OBSERVE, and the new name is shown" 2 'maybe a rename: "Claude Opus 5.5 .a. Fast mode .b."' \
  "| Claude Opus 5.5 |" "| Claude Opus 5.5 (a) Fast mode (b) |"

# 5 (Nit): a price row outside the table is never ignored.
ROW="| Claude Opus 9 | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok"
arm "a price row after a blank line: CANNOT-OBSERVE" 2 'price row outside the table' \
  "<sup>1</sup> A footnote." "$ROW |

<sup>1</sup> A footnote."
arm "the same without its closing pipe: CANNOT-OBSERVE" 2 'price row outside the table' \
  "<sup>1</sup> A footnote." "$ROW

<sup>1</sup> A footnote."
arm "a price row before the table: CANNOT-OBSERVE" 2 'price row outside the table' \
  "## Model pricing" "$ROW |

## Model pricing"

# ── Review of fdfb79b3 ─────────────────────────────────────────────────────
# 1 (Must): an over-threshold tier row with no base row is not a base rate.
BASE_TIER="| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | \$0.10 / MTok | \$0.125 / MTok | \$0.20 / MTok | \$0.01 / MTok | \$0.50 / MTok |
"
OVER_ROW="| Claude Haiku 5.5 (for prompts over 100,000 tokens) | \$0.50 / MTok | \$0.625 / MTok | \$1 / MTok | \$0.05 / MTok | \$2.50 / MTok |"
arm "an over-threshold row with no base row: CANNOT-OBSERVE" 2 'over-threshold row with no base row' \
  "$BASE_TIER$OVER_ROW" "| Claude Haiku 5.5 (for prompts over 100,000 tokens) | \$0.10 / MTok | \$0.125 / MTok | \$0.20 / MTok | \$0.01 / MTok | \$0.50 / MTok |"
# The same class: a note that changes what the row prices is not dropped.
arm "a note the reader does not know stays in the name: UNMAPPED" 3 'UNMAPPED: .*Claude Mythos 5 .batch.' \
  "| Claude Mythos 5 ([limited availability](https://example.invalid/limited)) |" "| Claude Mythos 5 (batch) |"

# 2 (Must): one rule for every line outside the table that names a Claude
# model and holds a price in pipe-separated form, whatever its exact shape.
detached() {
  arm "detached price row, $1: CANNOT-OBSERVE" 2 'price row outside the table' \
    "<sup>1</sup> A footnote." "$2

<sup>1</sup> A footnote."
}
CELLS="\$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok"
detached "no leading pipe" "Claude New | $CELLS |"
detached "no outer pipes" "Claude New | $CELLS"
detached "in a blockquote" "> | Claude Opus 9 | $CELLS |"
detached "in a nested blockquote without a leading pipe" "> > Claude Opus 9 | $CELLS"
detached "in a list item" "- Claude Opus 9 | $CELLS |"
detached "seven cells" "| Claude Opus 9 | $CELLS | \$1 / MTok |"
detached "three cells" "| Claude Opus 9 | \$1 / MTok | \$5 / MTok |"
detached "two cells" "Claude Opus 9 | \$1"
detached "bold name and linked price" "| **[Claude Opus 9](https://example.invalid)** | [\$1 / MTok](https://example.invalid) |"
detached "family name without Claude" "| Opus 9 | $CELLS |"
detached "name beside a bare link" "| https://example.invalid/x|Claude Opus 9 | $CELLS |"
detached "lower case" "| claude-opus-9 | $CELLS |"
detached "price without a dollar sign" "| Claude Opus 9 | 1 USD / MTok | 5 USD / MTok |"
detached "indented as a code block" "    | Claude Opus 9 | $CELLS |"
# Exempt tables are exempt by heading and width, nothing wider.
arm "the batch table under another heading: CANNOT-OBSERVE" 2 'price row outside the table' \
  "### Batch processing" "### Something new"
arm "a full price row inside an exempt section: CANNOT-OBSERVE" 2 'price row outside the table' \
  "| Claude Opus 5.5 | \$2 / MTok | \$10 / MTok |" "| Claude Opus 5.5 | \$2 / MTok | \$10 / MTok |
| Claude Opus 9 | $CELLS |"
arm "prose that names a model and a price, with no pipe, stays allowed" 0 '^OK: ' \
  "<sup>1</sup> A footnote." "Claude Opus 5.5 costs \$4 per million input tokens."

# 3 (Must): zero comparisons win over UNMAPPED and UNPRICED, in both modes.
for flag in "$CHECK_FLAG" ""; do
  with_vocab "zero comparisons beside unpriced models (${flag:-report mode}): CANNOT-OBSERVE" 2 \
    'Refusing to report OK from zero' "$flag" 'for (const k of Object.keys(pricing)) if (k.startsWith("claude")) delete pricing[k];'
done

# 7 (Nit): `##[command]` is an older runner command form that may work mid-line.
arm "an unknown name holding a runner command: printed without # or backticks" 3 'Claude Opus 9 .u0023.u0023.error.x.u0060' \
  "| Claude Mythos 5 (" "| Claude Opus 9 ##[error]x\` | $CELLS |
| Claude Mythos 5 ("

# ── Review of 8c7e2cd5 ─────────────────────────────────────────────────────
# 1 (Must): six cells with a dollar cell are a price row whatever the name
# says. These rows were refused by the first version of the rule; the rule on
# model names is an addition to it and must never replace it.
both_modes() {
  local label="$1" row="$2" place="$3" flag rc page="$FIX/both-$RANDOM.md"
  cp "$FIXTURES/page.md" "$page"
  if [[ "$place" == before ]]; then
    replace_in "$page" "## Model pricing" "$row

## Model pricing"
  else
    replace_in "$page" "<sup>1</sup> A footnote." "$row

<sup>1</sup> A footnote."
  fi
  for flag in "$CHECK_FLAG" ""; do
    rc=0
    ( cd "$TREE" && CC_PRICING_DOC_FILE="$page" node scripts/check-model-pricing-tiers.mjs ${flag:+"$flag"} >"$page.out" 2>&1 ) || rc=$?
    expect "six-cell price row, $label (${flag:-report mode}): CANNOT-OBSERVE" 2 "$page.out" 'price row outside the table' "$rc"
  done
}
both_modes "after a blank line" "$ROW |" after
both_modes "without its closing pipe" "$ROW" after
both_modes "before the table" "$ROW |" before
both_modes "unknown family name" "| Capybara 1 | $CELLS |" after
both_modes "empty name" "| | $CELLS |" after
both_modes "name glued to its number" "| Opus9 | $CELLS |" after
both_modes "name joined by underscores" "| claude_opus_9 | $CELLS |" after
both_modes "name only in a link target" "| [new](https://example.invalid/claude-opus-9) | $CELLS |" after
both_modes "unknown name, no leading pipe" "Capybara 1 | $CELLS |" after
both_modes "unknown name, in a blockquote" "> | Capybara 1 | $CELLS |" after
both_modes "unknown name, dollar cell without a number" "| Capybara 1 | \$TBD | x | x | x | x |" after

# 2 (Nit): a price may start with the decimal point.
detached "price without a leading zero" "Claude Opus 9 | \$.50"

# 3 (Nit): a printed name is printable ASCII only. DEL, U+0085, U+202E, U+2028.
ODD="$(printf '\177\302\205\342\200\256\342\200\250')"
arm "an unknown name holding non-ASCII: UNMAPPED, printed escaped" 3 \
  'Claude Opus 9.u007f.u0085.u202e.u2028x' \
  "| Claude Mythos 5 (" "| Claude Opus 9${ODD}x | $CELLS |
| Claude Mythos 5 ("

# 4 (Nit): only the retirement notes on the page are known, not any text that
# starts with the word.
arm "a note that only starts like a retirement note: UNMAPPED" 3 'UNMAPPED: .*retired price, fast mode' \
  "([limited availability](https://example.invalid/limited))" "([retired price, fast mode](https://example.invalid/u))"
for note in "retired, except on Amazon Bedrock (bedrock-runtime)" \
  "retired, except on Claude Models on Google Cloud (Google managed) and Bedrock" \
  "retired, except on Claude Models on Google Cloud (Google managed)"; do
  arm "known note: $note" 0 '^OK: ' "[limited availability]" "[$note]"
done

# ── Review of 05b0695f ─────────────────────────────────────────────────────
# 1 (Must): cells are split on unescaped pipes only, and five or more cells
# with a dollar cell are a price row under any name.
both_modes "escaped pipe in the name" "| Capybara \\| 1 | $CELLS |" after
both_modes "escaped pipes in every cell" "| a \\| b | \$1 \\| x | \$1 | \$1 | \$1 | \$1 |" after
both_modes "five cells, unknown name" "| Capybara 1 | \$1 / MTok | \$1 / MTok | \$1 / MTok | \$1 / MTok |" after
both_modes "seven cells, unknown name" "| Capybara 1 | $CELLS | \$1 / MTok |" after
both_modes "eight cells, unknown name" "| Capybara 1 | $CELLS | \$1 / MTok | \$1 / MTok |" after
both_modes "eight cells, one dollar cell" "| a | b | c | d | e | f | g | \$1 |" after

# 2: each gap the PR body lists, pinned as what it is: passes today.
arm "not seen: four cells, no Claude model named" 0 '^OK: ' \
  "<sup>1</sup> A footnote." "| Capybara 1 | \$1 / MTok | \$1 / MTok | \$1 / MTok |

<sup>1</sup> A footnote."
arm "not seen: prices as USD only, no Claude model named" 0 '^OK: ' \
  "<sup>1</sup> A footnote." "| Capybara 1 | 1 USD | 1 USD | 1 USD | 1 USD | 1 USD |

<sup>1</sup> A footnote."
arm "not seen: prices as character references, no Claude model named" 0 '^OK: ' \
  "<sup>1</sup> A footnote." "| Capybara 1 | &#36;1 | &#36;1 | &#36;1 | &#36;1 | &#36;1 |

<sup>1</sup> A footnote."
arm "not seen: a Claude model with a character-reference price only" 0 '^OK: ' \
  "<sup>1</sup> A footnote." "| Claude Opus 9 | &#36;1 |

<sup>1</sup> A footnote."
# And the other side of the line: a Claude model is caught with fewer cells.
detached "Claude model, four cells" "| Claude Opus 9 | \$1 / MTok | \$1 / MTok | \$1 / MTok |"
detached "Claude model, USD price only" "| Claude Opus 9 | 1 USD / MTok |"

arm "a later table of another width stays allowed" 0 '^OK: ' \
  "| **Billing unit** | Something |" "| **Billing unit** | \$1 / MTok |"

# Zero-compared also when the page has both rows but the vocab prices neither.
page="$FIXTURES/page.md"
printf '{ "pricing": { "gemini-3.8-flash": { "input_per_mtok": 1, "output_per_mtok": 2, "cache_read_per_mtok": 0.1, "cache_write_per_mtok": 1 } } }\n' \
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
