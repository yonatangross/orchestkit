#!/usr/bin/env node
/**
 * Pin models.vocab.json pricing to Claude's published prices.
 *
 * WHY. `lib/models.vocab.json` carries a per-model price table that
 * `cost-estimator.ts` uses for every cost figure. Nothing checked it against
 * the prices Claude Code and the API actually charge (#3878).
 *
 * EVIDENCE SOURCES (--source, or CC_PROBE_SOURCE; default docs)
 *
 *   docs    The pricing docs page as markdown (scripts/lib/claude-pricing-page.mjs),
 *           display names mapped to model ids by that module's committed table.
 *           Read from CC_PRICING_DOC_FILE when set (tests), else fetched from
 *           the page. The page is UNVERSIONED: a table shape the parser does not
 *           recognise is CANNOT-OBSERVE, never a pass.
 *   binary  The price catalog compiled into the CC binary:
 *             pricing_tiers:{tier_3_15:{input:3,output:15,cache_write_5m:3.75,
 *                            cache_write_1h:6,cache_read:0.3,web_search:0.01},...}
 *             {id:"claude-fable-5-1",...,pricing:"tier_10_50_cache_read_0_25",...}
 *           Tier names are opaque labels, so the tier's numbers are read from the
 *           table. From CC 2.1.351 the CLI ships as Bun bytecode and this source
 *           is CANNOT-OBSERVE; it stays for older CLIs and older evidence records.
 *
 * Both compare four numbers per model: input, output, cache_read and
 * cache_write (the vocab's cache_write is the 5-minute write).
 *
 * VERDICTS (exit code), in the shape of scripts/derive-cc-output-keys.mjs:
 *   0 OK               every vocab model with a source row matches, and at
 *                      least one was compared
 *   1 DRIFT            a vocab row disagrees with the source; fix the vocab
 *   2 CANNOT-OBSERVE   no source read (fetch failed, page shape not
 *                      recognised, no binary or no catalog rows), zero vocab
 *                      models compared (an OK from nothing is no OK), or a
 *                      vocab model has no page row and is not on the reviewed
 *                      list of models the page does not price
 *   3 UNMAPPED (docs)  a page row names a model the committed display-name
 *                      table does not know; decide whether the vocab prices it
 *     UNPRICED (docs)  the table maps a page row to a model id the vocab does
 *                      not price (null in the table means: on purpose)
 *     UNKNOWN-TIER (binary) a catalog row names a tier the table lacks
 *   With several findings, 2 wins, then 1, then 3 (docs); binary: 2, 3, 1.
 *
 * Usage:
 *   node scripts/check-model-pricing-tiers.mjs           print the comparison; exits 2
 *                                                        when blind, otherwise 0
 *   node scripts/check-model-pricing-tiers.mjs --check   same, exit non-zero on 1/2/3
 *
 * Reads only. The binary lookup is a copy of derive-cc-output-keys.mjs's (nothing checks they agree; native
 * installer versions dir first, then PATH with symlinks resolved).
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  DISPLAY_NAME_TO_MODEL_ID,
  PRICING_PAGE_URL,
  PricingShapeError,
  VOCAB_MODELS_NOT_ON_PAGE,
  baseRows,
  parsePricingTable,
  quoted,
} from './lib/claude-pricing-page.mjs';
import { fetchCapped, readRegularFile } from './lib/read-evidence.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VOCAB_PATH = join(ROOT, 'src/hooks/src/lib/models.vocab.json');
const CHECK = process.argv.includes('--check');
const EPS = 1e-6;
const MAX_PAGE_BYTES = 2 * 1024 * 1024; // the page measured 40 KB

function findBinary() {
  return binaryFromVersionsDir() ?? binaryFromPath();
}

function binaryFromVersionsDir() {
  const versions = join(homedir(), '.local/share/claude/versions');
  if (!existsSync(versions)) return null;
  const candidates = readdirSync(versions)
    .filter((n) => /^\d+\.\d+\.\d+$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  if (candidates.length === 0) return null;
  const newest = join(versions, candidates[candidates.length - 1]);
  return statSync(newest).isFile() ? { path: newest, version: candidates[candidates.length - 1] } : null;
}

function binaryFromPath() {
  for (const dir of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, 'claude');
    if (!existsSync(candidate)) continue;
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isFile()) continue;
      const m = real.match(/\/versions\/(\d+\.\d+\.\d+)$/);
      return { path: real, version: m ? m[1] : 'unknown' };
    } catch {
      continue; // silent: known-noise (broken symlink or unreadable entry on PATH; keep looking)
    }
  }
  return null;
}

/** The `pricing_tiers:{name:{input,output,cache_write_5m,cache_write_1h,cache_read,...},...}` table. */
export function pricingTiers(buf) {
  const tiers = new Map();
  const needle = Buffer.from('pricing_tiers:{');
  const start = buf.indexOf(needle);
  if (start === -1) return tiers;
  const text = buf.subarray(start, start + 4000).toString('latin1');
  // The table ends at the first `}}` (last tier's closing brace + the table's own).
  const end = text.indexOf('}}');
  const body = end === -1 ? text : text.slice(0, end + 1);
  const re = /([A-Za-z0-9_]+):\{input:([\d.]+),output:([\d.]+),cache_write_5m:([\d.]+),cache_write_1h:([\d.]+),cache_read:([\d.]+)/g;
  for (const m of body.matchAll(re)) {
    tiers.set(m[1], {
      input: Number(m[2]),
      output: Number(m[3]),
      cacheWrite5m: Number(m[4]),
      cacheWrite1h: Number(m[5]),
      cacheRead: Number(m[6]),
    });
  }
  return tiers;
}

/** Every `{id:"claude-…"` catalog row that carries a pricing tier name. */
export function catalogRows(buf) {
  const rows = new Map();
  const needle = Buffer.from('{id:"claude-');
  let pos = 0;
  while ((pos = buf.indexOf(needle, pos)) !== -1) {
    const slice = buf.subarray(pos, pos + 2000).toString('latin1');
    const next = slice.indexOf('{id:"', 5);
    const row = next === -1 ? slice : slice.slice(0, next);
    const id = /^\{id:"([^"]+)"/.exec(row)?.[1];
    const tier = /pricing:"([^"]+)"/.exec(row)?.[1];
    const firstParty = /first_party:"([^"]+)"/.exec(row)?.[1] ?? null;
    if (id && tier && !rows.has(id)) rows.set(id, { tier, firstParty });
    pos += needle.length;
  }
  return rows;
}

/**
 * True when the binary holds a Bun bytecode module (`// @bun @bytecode`).
 * Since CC 2.1.351 at the latest the CLI ships that way with its source text
 * stripped, which is why the two literals above stopped matching. Used only to
 * name the cause of a CANNOT-OBSERVE; it never turns one into a pass.
 */
export function shipsBytecodeOnly(buf) {
  return buf.indexOf(Buffer.from('// @bun @bytecode')) !== -1;
}

function near(a, b) {
  return Math.abs(a - b) < EPS;
}

function mainBinary() {
  const bin = findBinary();
  if (!bin) {
    console.log('CANNOT-OBSERVE: no claude binary found (versions dir or PATH).');
    return 2;
  }
  const buf = readFileSync(bin.path);
  const tiers = pricingTiers(buf);
  const rows = catalogRows(buf);
  console.log(`binary: ${bin.path} (${bin.version}), ${buf.length} bytes, ${tiers.size} pricing tiers, ${rows.size} priced catalog rows`);
  if (tiers.size === 0 || rows.size === 0) {
    const bytecode = shipsBytecodeOnly(buf);
    if (tiers.size === 0) {
      console.log('CANNOT-OBSERVE: no `pricing_tiers:{…}` table was found; the catalog layout changed.');
    } else {
      console.log(`CANNOT-OBSERVE: the \`pricing_tiers:{…}\` table was read (${tiers.size} tier(s)) but no \`{id:"claude-…",…pricing:"…"}\` catalog rows were found, so no model can be tied to a tier.`);
    }
    if (bytecode) {
      // Explain only the evidence that is missing: a table that WAS read is
      // not stored as bytecode constants, and rows that were read are not atoms.
      const absent = [];
      if (tiers.size === 0) absent.push('tier table');
      if (rows.size === 0) absent.push('catalog rows');
      console.log(`  The binary carries a Bun bytecode module ("// @bun @bytecode") and no source-form ${absent.join(' or ')}.`);
      console.log('  CC ships its CLI as bytecode with the source stripped, so:');
      if (rows.size === 0) {
        console.log('    model ids and the tier each row names exist only as string atoms, with no row tying them;');
      }
      if (tiers.size === 0) {
        console.log('    tier names exist only as string atoms and the tier prices as bytecode constants;');
      }
      console.log('  a pattern cannot recover that. This check needs another evidence source.');
    }
    return 2;
  }
  console.log(`tiers: ${[...tiers.keys()].join(', ')}`);

  const byFirstParty = new Map();
  for (const [id, r] of rows) if (r.firstParty) byFirstParty.set(r.firstParty, id);

  const vocab = JSON.parse(readFileSync(VOCAB_PATH, 'utf8'));
  const pricing = vocab.pricing ?? {};
  let drift = 0;
  let unknown = 0;
  let compared = 0;
  const lines = ['| vocab model | catalog row | tier | verdict |', '|---|---|---|---|'];
  for (const [model, p] of Object.entries(pricing)) {
    const rowId = rows.has(model) ? model : byFirstParty.get(model);
    if (!rowId) {
      lines.push(`| ${model} | (none) | | not in catalog, vocab unverified |`);
      continue;
    }
    const { tier } = rows.get(rowId);
    const t = tiers.get(tier);
    if (!t) {
      unknown += 1;
      lines.push(`| ${model} | ${rowId} | ${tier} | UNKNOWN-TIER (not in the pricing_tiers table) |`);
      continue;
    }
    compared += 1;
    const diffs = [];
    if (!near(t.input, p.input_per_mtok)) diffs.push(`input ${p.input_per_mtok} vs ${t.input}`);
    if (!near(t.output, p.output_per_mtok)) diffs.push(`output ${p.output_per_mtok} vs ${t.output}`);
    if (!near(t.cacheRead, p.cache_read_per_mtok)) diffs.push(`cache_read ${p.cache_read_per_mtok} vs ${t.cacheRead}`);
    if (!near(t.cacheWrite5m, p.cache_write_per_mtok)) diffs.push(`cache_write ${p.cache_write_per_mtok} vs ${t.cacheWrite5m}`);
    if (diffs.length) {
      drift += 1;
      lines.push(`| ${model} | ${rowId} | ${tier} | DRIFT: ${diffs.join('; ')} |`);
    } else {
      lines.push(`| ${model} | ${rowId} | ${tier} | ok |`);
    }
  }
  console.log(lines.join('\n'));

  const unpriced = [...rows.keys()].filter((id) => !pricing[id] && !pricing[rows.get(id).firstParty ?? '']);
  if (unpriced.length) console.log(`\ncatalog rows with no vocab price (informational): ${unpriced.join(', ')}`);

  // Before any finding: exit 3 from a run that compared nothing would read as
  // success in report mode.
  if (compared === 0) {
    console.log('\nCANNOT-OBSERVE: the table and catalog rows were read, but no vocab model has a catalog row with a known tier, so');
    console.log('  nothing was compared. Refusing to report OK from zero comparisons.');
    return 2;
  }
  if (unknown) {
    console.log(`\nUNKNOWN-TIER: ${unknown} catalog row(s) name a tier the pricing_tiers table does not define; read the binary before changing anything.`);
    return 3;
  }
  if (drift) {
    console.log(`\nDRIFT: ${drift} vocab row(s) disagree with the binary; update src/hooks/src/lib/models.vocab.json.`);
    return 1;
  }
  console.log(`\nOK: every priced vocab model with a catalog row matches its tier (${compared} compared).`);
  return 0;
}

function selectedSource() {
  const i = process.argv.indexOf('--source');
  const requested = i !== -1 ? process.argv[i + 1] : process.env.CC_PROBE_SOURCE;
  return requested || 'docs';
}

/** The page text and where it came from; throws PricingShapeError when unreadable. */
async function readPricingPage() {
  const file = process.env.CC_PRICING_DOC_FILE;
  if (file) {
    if (!existsSync(file)) throw new PricingShapeError(`CC_PRICING_DOC_FILE is not a file: ${file}`);
    try {
      return { text: readRegularFile(file, { maxBytes: MAX_PAGE_BYTES, label: 'the page file' }), from: file };
    } catch (err) {
      throw new PricingShapeError(`cannot read CC_PRICING_DOC_FILE ${file}: ${err.message}`);
    }
  }
  try {
    const body = await fetchCapped(PRICING_PAGE_URL, { maxBytes: MAX_PAGE_BYTES, timeoutMs: 30_000 });
    return { text: body.toString('utf8'), from: PRICING_PAGE_URL };
  } catch (err) {
    throw new PricingShapeError(`fetch ${PRICING_PAGE_URL} failed: ${err.message}`);
  }
}

async function mainDocs() {
  let page;
  let rows;
  let skipped;
  try {
    page = await readPricingPage();
    ({ rows, skipped } = baseRows(parsePricingTable(page.text)));
  } catch (err) {
    if (!(err instanceof PricingShapeError)) throw err;
    console.log(`CANNOT-OBSERVE: ${err.message}`);
    console.log('  The pricing page is unversioned; its table shape is the only contract this check has.');
    console.log('  Read the page, then update scripts/lib/claude-pricing-page.mjs. Nothing was compared.');
    return 2;
  }
  const digest = createHash('sha256').update(page.text).digest('hex').slice(0, 12);
  console.log(`pricing page: ${page.from} (sha256 ${digest}), ${rows.length + skipped.length} table rows`);
  for (const row of skipped) console.log(`  skipped later row for ${row.name}: ${quoted(row.rawName)}`);

  const byId = new Map();
  // Names the table does not know come from the page as is: print them escaped.
  const unmapped = [];
  for (const row of rows) {
    if (!DISPLAY_NAME_TO_MODEL_ID.has(row.name)) {
      unmapped.push(quoted(row.name));
      continue;
    }
    const id = DISPLAY_NAME_TO_MODEL_ID.get(row.name);
    if (id) byId.set(id, row);
  }

  let vocab;
  try {
    vocab = JSON.parse(readFileSync(VOCAB_PATH, 'utf8'));
  } catch (err) {
    console.log(`CANNOT-OBSERVE: cannot read ${VOCAB_PATH}: ${err.message}`);
    return 2;
  }
  const pricing = vocab.pricing ?? {};
  let drift = 0;
  let compared = 0;
  const mappedIds = new Set(DISPLAY_NAME_TO_MODEL_ID.values());
  const missing = [];
  const unverified = [];
  const lines = ['| vocab model | page row | verdict |', '|---|---|---|'];
  for (const [model, p] of Object.entries(pricing)) {
    const row = byId.get(model);
    if (!row) {
      // A mapped model is never excused by the reviewed list.
      const reviewed = !mappedIds.has(model) && VOCAB_MODELS_NOT_ON_PAGE.get(model);
      if (mappedIds.has(model)) missing.push(model);
      else if (!reviewed) unverified.push(model);
      lines.push(`| ${model} | (none) | ${reviewed ? `reviewed: not priced on this page (${reviewed})` : 'NO EVIDENCE: not on the page'} |`);
      continue;
    }
    compared += 1;
    const diffs = [];
    if (!near(row.input, p.input_per_mtok)) diffs.push(`input ${p.input_per_mtok} vs ${row.input}`);
    if (!near(row.output, p.output_per_mtok)) diffs.push(`output ${p.output_per_mtok} vs ${row.output}`);
    if (!near(row.cacheRead, p.cache_read_per_mtok)) diffs.push(`cache_read ${p.cache_read_per_mtok} vs ${row.cacheRead}`);
    if (!near(row.cacheWrite5m, p.cache_write_per_mtok)) diffs.push(`cache_write ${p.cache_write_per_mtok} vs ${row.cacheWrite5m}`);
    if (diffs.length) {
      drift += 1;
      lines.push(`| ${model} | ${row.name} | DRIFT: ${diffs.join('; ')} |`);
    } else {
      lines.push(`| ${model} | ${row.name} | ok |`);
    }
  }
  console.log(lines.join('\n'));

  const unpriced = [...byId.keys()].filter((id) => !pricing[id]);
  const stale = [...VOCAB_MODELS_NOT_ON_PAGE.keys()].filter((id) => !pricing[id] || byId.has(id));
  if (stale.length) console.log(`\nSTALE: VOCAB_MODELS_NOT_ON_PAGE lists model(s) it no longer needs to; remove: ${stale.join(', ')}`);

  if (compared === 0) {
    console.log('\nCANNOT-OBSERVE: the page table was read, but no vocab model maps to a row, so nothing was');
    console.log('  compared. Refusing to report OK from zero comparisons.');
    return 2;
  }
  if (missing.length) {
    console.log(`\nCANNOT-OBSERVE: the page has no row for ${missing.length} model(s) the display-name table maps: ${missing.join(', ')}.`);
    console.log('  Either the page was cut short, or it dropped the model. If it dropped it, map the display name to');
    console.log('  null in scripts/lib/claude-pricing-page.mjs. The rows above were compared; the check is not complete.');
    if (unmapped.length) console.log(`  The page also lists unknown name(s), maybe a rename: ${unmapped.join(', ')}`);
    return 2;
  }
  if (unverified.length) {
    console.log(`\nCANNOT-OBSERVE: no evidence for ${unverified.length} vocab model(s): ${unverified.join(', ')}.`);
    console.log('  The page has no row that maps to them. Map the display name in scripts/lib/claude-pricing-page.mjs,');
    console.log('  or, for a model Anthropic does not sell, add it to VOCAB_MODELS_NOT_ON_PAGE there with the reason.');
    if (unmapped.length) console.log(`  The page also lists unknown name(s): ${unmapped.join(', ')}`);
    return 2;
  }
  if (drift) {
    console.log(`\nDRIFT: ${drift} vocab row(s) disagree with the pricing page; update src/hooks/src/lib/models.vocab.json.`);
    if (unmapped.length) console.log(`  Also UNMAPPED page rows: ${unmapped.join(', ')}`);
    if (unpriced.length) console.log(`  Also UNPRICED page models: ${unpriced.join(', ')}`);
    return 1;
  }
  if (unmapped.length) {
    console.log(`\nUNMAPPED: the page lists model(s) the display-name table does not know: ${unmapped.join(', ')}.`);
    console.log('  Add each to DISPLAY_NAME_TO_MODEL_ID in scripts/lib/claude-pricing-page.mjs (null if the vocab');
    console.log('  prices nothing for it), and price it in the vocab if hooks can run on it.');
  }
  if (unpriced.length) {
    console.log(`\nUNPRICED: the page prices model(s) the display-name table maps and the vocab does not price: ${unpriced.join(', ')}.`);
    console.log('  Price each in src/hooks/src/lib/models.vocab.json, or map its display name to null in');
    console.log('  scripts/lib/claude-pricing-page.mjs if the vocab deliberately prices nothing for it.');
  }
  if (unmapped.length || unpriced.length) return 3;
  console.log(`\nOK: every vocab model on the pricing page matches it (${compared} compared).`);
  return 0;
}

async function main() {
  const source = selectedSource();
  if (source === 'binary') return mainBinary();
  if (source === 'docs') return mainDocs();
  console.log(`CANNOT-OBSERVE: unknown evidence source "${source}" (expected docs or binary).`);
  return 2;
}

// Any failure not classified above (a read error in either source, a bug) is
// CANNOT-OBSERVE. An uncaught exception exits 1, which the workflow reads as
// DRIFT, a finding this run never made.
const rc = await main().catch((err) => {
  console.log(`CANNOT-OBSERVE: unexpected error, nothing was verified: ${err?.stack ?? err}`);
  return 2;
});
// Report mode prints findings without failing on them, but a run that could
// not read its evidence, or compared nothing, is never a success.
// Not process.exit(): it can deadlock on Node 24 (nodejs/node#64274).
process.exitCode = CHECK || rc === 2 ? rc : 0;
