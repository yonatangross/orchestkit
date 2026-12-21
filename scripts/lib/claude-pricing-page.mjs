/**
 * Read the model price table from the Claude pricing docs page (markdown).
 *
 * WHY. Until CC 2.1.350 the CLI binary carried its price catalog as source
 * text; from 2.1.351 it ships as Bun bytecode and the catalog is unreadable.
 * No machine-readable, versioned price source exists (the SDK declares only
 * cost fields, the models API carries no prices). The pricing docs page is
 * the best available source, and it is UNVERSIONED: one page, current prices,
 * no release tie. So the parser accepts exactly one table shape and throws
 * PricingShapeError on anything else, which the caller reports as
 * CANNOT-OBSERVE. A changed page must never read as a pass.
 *
 * Accepted shape (header text compared exactly, case and spacing normalised):
 *   | Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
 *   | :---- | :---- | ... |
 *   | Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |
 */

export const PRICING_PAGE_URL = 'https://platform.claude.com/docs/en/about-claude/pricing.md';

export const EXPECTED_HEADER = [
  'model',
  'base input tokens',
  '5m cache writes',
  '1h cache writes',
  'cache hits and refreshes',
  'output tokens',
];

/**
 * Display name on the page -> model id in src/hooks/src/lib/models.vocab.json.
 * Explicit on purpose: ids carry date suffixes the display name does not
 * (Sonnet 4.5, Haiku 4.5), so a derived mapping would guess. `null` means the
 * page lists the model and the vocab deliberately prices nothing for it. A
 * page row whose name is not a key here is UNMAPPED: a new model was listed
 * and someone must decide whether the vocab prices it.
 */
export const DISPLAY_NAME_TO_MODEL_ID = new Map([
  ['Claude Fable 5.2', 'claude-fable-5-2'],
  ['Claude Mythos 5.2', null],
  ['Claude Fable 5.1', 'claude-fable-5-1'],
  ['Claude Mythos 5.1', null],
  ['Claude Fable 5', 'claude-fable-5'],
  ['Claude Mythos 5', null],
  ['Claude Opus 5.6', 'claude-opus-5-6'],
  ['Claude Opus 5.5', 'claude-opus-5-5'],
  ['Claude Opus 5', 'claude-opus-5'],
  ['Claude Opus 4.8', 'claude-opus-4-8'],
  ['Claude Opus 4.7', 'claude-opus-4-7'],
  ['Claude Opus 4.6', 'claude-opus-4-6'],
  ['Claude Opus 4.5', null],
  ['Claude Opus 4.1', null],
  ['Claude Opus 4', null],
  ['Claude Sonnet 5.6', 'claude-sonnet-5-6'],
  ['Claude Sonnet 5.5', 'claude-sonnet-5-5'],
  ['Claude Sonnet 5', 'claude-sonnet-5'],
  ['Claude Sonnet 4.6', 'claude-sonnet-4-6'],
  ['Claude Sonnet 4.5', 'claude-sonnet-4-5-20250929'],
  ['Claude Sonnet 4', null],
  // Two rows on the page (prompts up to and over 100,000 tokens). The first
  // row, the base rate, is the one the vocab carries.
  ['Claude Haiku 5.5', 'claude-haiku-5-5'],
  ['Claude Haiku 4.5', 'claude-haiku-4-5-20251001'],
]);

/**
 * Vocab models this page does not price, each with the reason. Any other vocab
 * model that no page row covers is CANNOT-OBSERVE: nothing checked its price.
 * Add an entry only for a model Anthropic does not sell, never to turn the
 * check green. An entry the vocab no longer prices, or one the page now
 * covers, is reported STALE.
 */
export const VOCAB_MODELS_NOT_ON_PAGE = new Map([
  ['gemini-3.8-flash', 'a Google model; Anthropic does not price it'],
]);

export class PricingShapeError extends Error {}

function cells(line) {
  const t = line.trim();
  if (!t.startsWith('|') || !t.endsWith('|')) return null;
  return t.slice(1, -1).split('|').map((c) => c.trim());
}

/**
 * Page text as it may be printed: quoted, with everything outside printable
 * ASCII escaped, and `#` and backticks too, so it can neither start a runner
 * command (`::x::`, the older `##[x]`), nor close the code fence of the run
 * summary, nor reorder the line it is printed on.
 */
export function quoted(text) {
  return JSON.stringify(text).replace(
    /[#`]|[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * The notes the page puts after a name without changing what the row prices:
 * availability, retirement, and the prompt-size tier (see baseRows). The linked
 * notes are the exact wordings on the page. A note of any other wording
 * ("batch", "fast mode", a new retirement text) may name another price, so it
 * stays in the name and the row reads as UNMAPPED; read it, then add it here.
 */
const KNOWN_LINKED_NOTES = new Set([
  'limited availability',
  'retired, except on Amazon Bedrock (bedrock-runtime)',
  'retired, except on Claude Models on Google Cloud (Google managed)',
  'retired, except on Claude Models on Google Cloud (Google managed) and Bedrock',
]);
const LINKED_NOTE = /^\(\[([^\]]*)\]\([^()\s]*\)\)$/;
const TIER_NOTE = /^\(for prompts (?:up to|over) [\d,]+ tokens\)$/;
const isKnownNote = (note) => TIER_NOTE.test(note) || KNOWN_LINKED_NOTES.has(LINKED_NOTE.exec(note)?.[1]);

/** "Claude Opus 4.1 ([retired, ...](https://...))" -> "Claude Opus 4.1", for a known final note. */
export function displayName(cell) {
  let end = cell.length;
  if (cell.endsWith(')')) {
    let depth = 0;
    for (let i = cell.length - 1; i >= 0; i -= 1) {
      if (cell[i] === ')') depth += 1;
      else if (cell[i] === '(') depth -= 1;
      if (depth === 0) {
        if (isKnownNote(cell.slice(i))) end = i;
        break;
      }
    }
  }
  return cell.slice(0, end).replaceAll('**', '').trim();
}

/** "$0.20 / MTok<sup>1</sup>" -> 0.2; throws on any other shape. */
export function price(cell, where) {
  const m = /^\$(\d+(?:\.\d+)?)\s*\/\s*MTok(?:<sup>\d+<\/sup>)?$/.exec(cell.trim());
  if (!m) throw new PricingShapeError(`unrecognised price cell ${quoted(cell)} (${where})`);
  return Number(m[1]);
}

/**
 * The page's other tables that price Claude models, by heading and width.
 * They hold derived prices (cache reads, fast mode, batch), not the base rates
 * this check compares. A line under one of these headings with any other
 * number of cells is not excused.
 */
const OTHER_PRICE_TABLES = new Map([
  ['Prompt caching', 3],
  ['Fast mode pricing', 3],
  ['Batch processing', 3],
]);
const NAMES_A_MODEL = /\b(?:claude|opus|sonnet|haiku|fable|mythos)\b/i;
// Link targets: `platform.claude.com` in one is not a model name.
const LINK_TARGET = /\]\([^()\s]*\)|https?:\/\/[^\s|]+/g;
const HOLDS_A_PRICE = /\$\s*\.?\d|\d\s*(?:USD|\/\s*MTok)\b/i;

/**
 * Five or more cells and a dollar sign in one of them, whatever the cells
 * say. Quote marks and both outer pipes are optional. Cells are counted at
 * every pipe, escaped (`\\|`) or not: an escaped pipe can only add a cell to
 * the count, never hide one, so a row cannot slip under five by escaping.
 */
const WIDE_ROW_CELLS = 5;
function isWidePriceRow(line) {
  const c = line.replace(/^[>\s]+/, '').replace(/^\|/, '').replace(/\|$/, '').split('|');
  return c.length >= WIDE_ROW_CELLS && c.some((x) => x.includes('$'));
}

/**
 * Line numbers (0-based) outside `from`..`to` that look like a price row. Two
 * rules, and a line that meets either one counts:
 *   1. five or more cells (every pipe counts) with a `$` in one of
 *      them, under any name, known or not, or none
 *   2. a line of any width that names a Claude model and holds a price in
 *      pipe-separated form, unless it belongs to one of OTHER_PRICE_TABLES
 * Rule 2 only adds to rule 1. Do not narrow rule 1 by name: a new model family
 * is exactly the row nobody has listed yet.
 */
function strayPriceLines(lines, from, to) {
  const stray = [];
  let heading = '';
  for (let k = 0; k < lines.length; k += 1) {
    const line = lines[k].trim();
    if (/^#{1,6}\s/.test(line)) heading = line.replace(/^#+/, '').trim();
    if ((k >= from && k < to) || !line.includes('|')) continue;
    if (isWidePriceRow(line)) {
      stray.push(k);
      continue;
    }
    if (!NAMES_A_MODEL.test(line.replace(LINK_TARGET, ' ')) || !HOLDS_A_PRICE.test(line)) continue;
    if (cells(line)?.length !== (OTHER_PRICE_TABLES.get(heading) ?? -1)) stray.push(k);
  }
  return stray;
}

/**
 * Parse the model price table. Returns rows in page order:
 *   { name, rawName, input, cacheWrite5m, cacheWrite1h, cacheRead, output }
 * Throws PricingShapeError when the header is absent, appears twice, or any
 * row has the wrong cell count or a price cell of another shape, when the
 * table has no rows, and when a line outside the table looks like a price row
 * (see strayPriceLines for the two rules and the three exempt tables). Not
 * seen: a row of fewer than five cells that names no Claude model, a row with
 * no literal `$` (`1 USD`, `&#36;1`) that names no Claude model, a Claude row
 * whose only price is a character reference, and prices in prose.
 */
export function parsePricingTable(markdown) {
  const lines = markdown.split('\n');
  const headerAt = [];
  for (let i = 0; i < lines.length; i += 1) {
    const c = cells(lines[i]);
    if (!c) continue;
    const norm = c.map((x) => x.toLowerCase().replace(/\s+/g, ' '));
    if (norm.length === EXPECTED_HEADER.length && norm.every((x, k) => x === EXPECTED_HEADER[k])) {
      headerAt.push(i);
    }
  }
  if (headerAt.length === 0) {
    throw new PricingShapeError(`no table with the header | ${EXPECTED_HEADER.join(' | ')} |`);
  }
  if (headerAt.length > 1) {
    throw new PricingShapeError(`the price table header appears ${headerAt.length} times; cannot tell which is current`);
  }
  const start = headerAt[0];
  const sep = cells(lines[start + 1] ?? '');
  if (!sep || sep.length !== EXPECTED_HEADER.length || !sep.every((c) => /^:?-{3,}:?$/.test(c))) {
    throw new PricingShapeError('the price table header is not followed by a separator row');
  }
  const rows = [];
  let i = start + 2;
  for (; i < lines.length; i += 1) {
    const line = lines[i];
    const where = `line ${i + 1}`;
    // The table ends at the first line that does not start with a pipe. A
    // line that starts with one but does not close is a broken row, not the
    // end of the table: stopping there would skip every row after it.
    if (!line.trim().startsWith('|')) break;
    const c = cells(line);
    if (!c) throw new PricingShapeError(`malformed table row, no closing pipe (${where})`);
    if (c.length !== EXPECTED_HEADER.length) {
      throw new PricingShapeError(`row has ${c.length} cells, expected ${EXPECTED_HEADER.length} (${where})`);
    }
    rows.push({
      name: displayName(c[0]),
      rawName: c[0],
      input: price(c[1], where),
      cacheWrite5m: price(c[2], where),
      cacheWrite1h: price(c[3], where),
      cacheRead: price(c[4], where),
      output: price(c[5], where),
    });
  }
  if (rows.length === 0) throw new PricingShapeError('the price table has no rows');
  // Markdown folds a non-blank line straight after a table into it as a row,
  // so text there means the table was not what this parser read.
  if (i < lines.length && lines[i].trim() !== '') {
    throw new PricingShapeError(`the price table is followed by a non-blank line (line ${i + 1})`);
  }
  // A row cut off from the table (a blank line in the middle of it) would
  // otherwise be a model nobody compares.
  const stray = strayPriceLines(lines, start, i);
  if (stray.length > 0) {
    throw new PricingShapeError(`a price row outside the table (line ${stray.map((k) => k + 1).join(', ')})`);
  }
  return rows;
}

/**
 * Display names the page may list twice, one row per prompt-size tier. The
 * first row (prompts up to the threshold) is the base rate the vocab carries;
 * the second must be the over-threshold row. Any other repeat is ambiguous.
 */
export const PROMPT_TIER_MODELS = new Set(['Claude Haiku 5.5']);
const TIER_UP_TO = /\(for prompts up to ([\d,]+) tokens\)$/;
const TIER_OVER = /\(for prompts over ([\d,]+) tokens\)$/;

/**
 * One row per display name. Returns { rows, skipped } where skipped lists the
 * over-threshold tier rows that were set aside. Throws PricingShapeError on
 * any other duplicate, an over-threshold row without its base row, or a tier pair in the wrong form or order, or whose
 * two thresholds differ (a gap or an overlap: not one model's two tiers).
 */
export function baseRows(rows) {
  const byName = new Map();
  const skipped = [];
  for (const row of rows) {
    const first = byName.get(row.name);
    if (!first) {
      // Only the pair tells which tier is the base rate.
      if (TIER_OVER.test(row.rawName)) {
        throw new PricingShapeError(`${quoted(row.name)} has an over-threshold row with no base row before it`);
      }
      byName.set(row.name, row);
      continue;
    }
    const upTo = TIER_UP_TO.exec(first.rawName)?.[1];
    const tiered =
      PROMPT_TIER_MODELS.has(row.name) &&
      upTo !== undefined &&
      upTo === TIER_OVER.exec(row.rawName)?.[1] &&
      !skipped.some((r) => r.name === row.name);
    if (!tiered) {
      throw new PricingShapeError(
        `${quoted(row.name)} appears twice and is not a recognised prompt-tier pair: ` +
          `${quoted(first.rawName)}, ${quoted(row.rawName)}`,
      );
    }
    skipped.push(row);
  }
  return { rows: [...byName.values()], skipped };
}
