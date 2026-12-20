#!/usr/bin/env node
/**
 * The registered Remotion compositions, read from src/Root.tsx, and the check
 * that no thumbnail or video is left over from a retired one.
 *
 * `node scripts/composition-ids.mjs --check-orphans` exits 1 on an orphan.
 * `--check-gallery` exits 1 on a gallery entry with no composition or
 * thumbnail; run it after rendering, which is what creates a missing one.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = path.join(ROOT, "..", "scripts", "generate-docs-data.js");
export const THUMBNAILS_DIR = path.join(ROOT, "..", "docs", "site", "public", "thumbnails");

export function registeredIds(source = fs.readFileSync(path.join(ROOT, "src", "Root.tsx"), "utf8")) {
  const tags = source.match(/<Composition\b/g) ?? [];
  const ids = [...source.matchAll(/<Composition\s+id="([^"]+)"/g)].map((m) => m[1]);
  // A computed id would be invisible here and its files would read as orphans.
  if (ids.length === 0 || ids.length !== tags.length) {
    throw new Error(`Root.tsx has ${tags.length} <Composition> tags but ${ids.length} literal ids`);
  }
  return ids;
}

/** Files named `<id><ext>` whose id is not registered. A leading `_` marks a non-composition file. */
export function orphans(dir, ext, ids = registeredIds()) {
  if (!fs.existsSync(dir)) return [];
  const known = new Set(ids);
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(ext) && !f.startsWith("_") && !known.has(f.slice(0, -ext.length)))
    .sort();
}

export function assertNoOrphans(dir, ext, ids) {
  const left = orphans(dir, ext, ids);
  if (left.length > 0) {
    throw new Error(`no registered composition for these files in ${dir}: ${left.join(", ")}. Delete them.`);
  }
}

/** Ids listed by the docs gallery generator (scripts/generate-docs-data.js). */
export function galleryIds(source = fs.readFileSync(GENERATOR, "utf8")) {
  const start = source.indexOf("const compositions = [\n");
  const block = source.slice(start, source.indexOf("\n  ];", start));
  const ids = start < 0 ? [] : [...block.matchAll(/\bid:\s*"([^"]+)"/g)].map((x) => x[1]);
  if (ids.length === 0) throw new Error("no compositions list in generate-docs-data.js");
  return ids;
}

/**
 * The reverse of orphans(): a gallery entry that is not registered, or whose
 * thumbnail is gone. The gallery requests /thumbnails/<id>.png for it.
 */
export function brokenEntries(entries = galleryIds(), dir = THUMBNAILS_DIR, ids = registeredIds()) {
  const known = new Set(ids);
  return entries.filter((id) => !known.has(id) || !fs.existsSync(path.join(dir, `${id}.png`)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes("--check-orphans")) assertNoOrphans(THUMBNAILS_DIR, ".png");
    if (process.argv.includes("--check-gallery")) {
      const broken = brokenEntries();
      if (broken.length > 0) {
        throw new Error(`gallery entries without a registered composition and thumbnail: ${broken.join(", ")}`);
      }
    }
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
