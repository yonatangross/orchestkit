#!/usr/bin/env node
/**
 * The registered Remotion compositions, read from src/Root.tsx, and the check
 * that no thumbnail or video is left over from a retired one.
 *
 * `node scripts/composition-ids.mjs --check-thumbnails` exits 1 on an orphan.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check-thumbnails")) {
    try {
      assertNoOrphans(THUMBNAILS_DIR, ".png");
    } catch (err) {
      console.error(`ERROR: ${err.message}`);
      process.exit(1);
    }
  }
}
