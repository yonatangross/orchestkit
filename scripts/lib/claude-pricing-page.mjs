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
  ['Claude Opus 5.5', 'claude-opus-5-5'],
  ['Claude Opus 5', 'claude-opus-5'],
  ['Claude Opus 4.8', 'claude-opus-4-8'],
  ['Claude Opus 4.7', 'claude-opus-4-7'],
  ['Claude Opus 4.6', 'claude-opus-4-6'],
  ['Claude Opus 4.5', null],
  ['Claude Opus 4.1', null],
  ['Claude Opus 4', null],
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

export class PricingShapeError extends Error {}

function cells(line) {
  const t = line.trim();
  if (!t.startsWith('|') || !t.endsWith('|')) return null;
  return t.slice(1, -1).split('|').map((c) => c.trim());
}

/**
 * "Claude Opus 4.1 ([retired, ...](https://...))" -> "Claude Opus 4.1".
 * One parenthesised note at the end of the cell is dropped; any other text
 * stays, so a name this table does not know reads as UNMAPPED.
 */
export function displayName(cell) {
  const note = cell.endsWith(')') ? cell.indexOf('(') : -1;
  return (note === -1 ? cell : cell.slice(0, note)).replaceAll('**', '').trim();
}

/** "$0.20 / MTok<sup>1</sup>" -> 0.2; throws on any other shape. */
export function price(cell, where) {
  const m = /^\$(\d+(?:\.\d+)?)\s*\/\s*MTok(?:<sup>\d+<\/sup>)?$/.exec(cell.trim());
  if (!m) throw new PricingShapeError(`unrecognised price cell ${JSON.stringify(cell)} (${where})`);
  return Number(m[1]);
}

/**
 * Parse the model price table. Returns rows in page order:
 *   { name, rawName, input, cacheWrite5m, cacheWrite1h, cacheRead, output }
 * Throws PricingShapeError when the header is absent, appears twice, or any
 * row has the wrong cell count or a price cell of another shape, and when the
 * table has no rows.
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
 * any other duplicate, or a tier pair in the wrong form or order, or whose
 * two thresholds differ (a gap or an overlap: not one model's two tiers).
 */
export function baseRows(rows) {
  const byName = new Map();
  const skipped = [];
  for (const row of rows) {
    const first = byName.get(row.name);
    if (!first) {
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
        `${row.name} appears twice and is not a recognised prompt-tier pair: ` +
          `${JSON.stringify(first.rawName)}, ${JSON.stringify(row.rawName)}`,
      );
    }
    skipped.push(row);
  }
  return { rows: [...byName.values()], skipped };
}
