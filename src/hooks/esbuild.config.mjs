#!/usr/bin/env node
/**
 * esbuild configuration for OrchestKit hooks
 *
 * Phase 4: Code splitting - builds multiple event-based bundles
 * for faster per-hook load times (~77% reduction in load size)
 */

import { build, context, transform } from 'esbuild';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const isWatch = process.argv.includes('--watch');

/**
 * Where the bundles land. Defaults to ./dist; ORK_HOOKS_OUT_DIR redirects the
 * whole build somewhere else (#4334). Integration tests use
 * it to build into a temp dir, because building into a tracked dist dirtied a
 * release-owned file and raced every other test file reading those bundles.
 */
const OUT_DIR = resolve(process.env.ORK_HOOKS_OUT_DIR || './dist');

/**
 * Entry points for code splitting
 * Each entry point produces a separate bundle containing only hooks for that event type
 */
// The bundle inventory is bundles.json: the build and the release-owned guards
// (scripts/ci/hook-bundle-names.sh) read that one file. pretool holds the two
// guards, posttool the output redaction.
const entryPoints = readInventory();

// Same rule as scripts/ci/hook-bundle-names.sh: one flat, non-empty object of
// bundle name -> source path. An empty object would build nothing, exit 0 and
// leave the old bundles in dist. Enforced by src/__tests__/build/bundle-inventory.test.ts.
function readInventory() {
  const inventory = JSON.parse(readFileSync(new URL('./bundles.json', import.meta.url), 'utf8'));
  const entries =
    inventory && typeof inventory === 'object' && !Array.isArray(inventory) ? Object.entries(inventory) : [];
  const complete =
    entries.length > 0 &&
    entries.every(([name, source]) => /^[A-Za-z0-9_-]+$/.test(name) && typeof source === 'string' && source.length > 0);
  if (!complete) {
    throw new Error('bundles.json must be one non-empty object of bundle name to source path');
  }
  return inventory;
}

const commonBuildOptions = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  // Readable bundles (directory readiness): the plugin directory holds minified code for a
  // human reviewer ("Commit readable source instead of compiled, packed, or minified code",
  // pre-submission checklist). Unminified and indented with tabs (formatBundle),
  // the largest bundle, pretool.mjs, is about 167 KiB (the review gate has its own skill.mjs
  // since 2026-12-16), under the checklist's 256 KiB per-file line;
  // src/__tests__/build/bundle-readable.test.ts fails if a bundle is minified or
  // crosses that line. Measured 2026-12-13: no p50 latency change.
  minify: false,
  // Maps stay local for debugging: build-plugins.sh excludes *.map, so none ships. A map of
  // pretool.mjs would itself cross 256 KiB, and the bundle is already readable without one.
  sourcemap: 'external',
  metafile: true,
  // No `external` deps (#2017): hooks ship WITHOUT node_modules, so every dep
  // must be inlined or a node: builtin — an external would throw
  // ERR_MODULE_NOT_FOUND in the installed plugin. The SQLite engine is the
  // built-in `node:sqlite` (lazily loaded in session-registry.ts since #2005),
  // not the old native `better-sqlite3`; nothing in shipped code imports it.
  drop: isWatch ? [] : ['debugger'],
  define: {
    'process.env.NODE_ENV': isWatch ? '"development"' : '"production"',
  },
};

/**
 * esbuild indents with two spaces and has no option for it. One tab per level keeps the
 * same readable code and saves about 14 KB in pretool.mjs. Both versions must minify to the
 * same text, so a changed string (a template literal with an indented line) fails the build.
 * esbuild also emits the shell parser's single-character markers as raw control
 * bytes. Escape those literals before comparison and stamping so text readers
 * can inspect the bundle. Source map columns may shift, lines do not.
 */
async function formatBundle(file) {
  const spaces = readFileSync(file, 'utf8');
  const formatted = spaces
    .replace(/^(?: {2})+/gm, (indent) => '\t'.repeat(indent.length / 2))
    .replace(/"([\x01-\x05])"/g, (_, marker) => '"\\x0' + marker.charCodeAt(0) + '"');
  // Identifier minification picks names by character frequency, which escapes change.
  const [before, after] = await Promise.all([spaces, formatted].map((code) =>
    transform(code, { minifySyntax: true, minifyWhitespace: true, format: 'esm' })));
  if (before.code !== after.code) throw new Error(`formatting ${file} changes the program`);
  writeFileSync(file, formatted);
  return Buffer.byteLength(formatted);
}

/** Banner line 2 of every bundle until stampBuildId fills it in. Same length as an id. */
const BUILD_ID_PLACEHOLDER = '0'.repeat(16);

/**
 * Stamp one build id into every bundle: banner line 2, `// ork-build-id: <16 hex>`. The id is a
 * sha256 over every bundle's name and content while that line still holds the placeholder, so
 * identical source still gives byte-identical output (#2360) and a change to any bundle changes
 * the id in all of them. The id replaces a placeholder of the same length, so source map lines
 * and columns do not move. bin/run-hook.mjs blocks a hook when two bundles that may hold it
 * carry different ids (a skill.mjs left over from an older build would otherwise shadow a newer
 * pretool.mjs); bin/bundle-map.mjs reads the line (BUILD_ID_RE). Enforced by
 * src/__tests__/build/bundle-build-id.test.ts and src/__tests__/bin/run-hook-fail-closed.test.ts.
 */
function stampBuildId(names) {
  const hash = createHash('sha256');
  const codes = new Map();
  for (const name of [...names].sort()) {
    const code = readFileSync(join(OUT_DIR, `${name}.mjs`), 'utf8');
    codes.set(name, code);
    hash.update(`${name}\0`).update(code).update('\0');
  }
  const id = hash.digest('hex').slice(0, BUILD_ID_PLACEHOLDER.length);
  const line = `\n// ork-build-id: ${BUILD_ID_PLACEHOLDER}\n`;
  for (const [name, code] of codes) {
    const at = code.indexOf(line);
    if (at < 0 || at > 200) throw new Error(`${name}.mjs has no build id line in its banner`);
    writeFileSync(join(OUT_DIR, `${name}.mjs`), code.slice(0, at) + `\n// ork-build-id: ${id}\n` + code.slice(at + line.length));
  }
  console.log(`  build id: ${id}`);
  return id;
}

/**
 * Build split bundles (one per event type) + unified bundle for CLI tools
 */
async function buildSplitBundles() {
  const startTime = Date.now();
  // Deterministic (#2360): no generatedAt/buildTimeMs in the stats FILE — it is
  // committed (src/hooks/dist + plugins/ork-guards/hooks/dist) and must only change
  // when the bundles change. Build time is logged to the console instead.
  const stats = {
    mode: 'split',
    bundles: {},
    totalSize: 0,
    totalSizeKB: '0',
    inputs: 0,
  };

  console.log('Building split bundles...\n');

  for (const [name, entryPoint] of Object.entries(entryPoints)) {
    const outfile = join(OUT_DIR, `${name}.mjs`);
    const result = await build({
      ...commonBuildOptions,
      entryPoints: [entryPoint],
      outfile,
      // No timestamps in banners or stats (#2360): identical source must produce
      // byte-identical dist output, so committed bundles only diff when code
      // actually changes and the plugins/ drift gate can catch stale bundles.
      banner: {
        js: `// OrchestKit Hooks - ${name} bundle
// ork-build-id: ${BUILD_ID_PLACEHOLDER}
`,
      },
    });

    // Metafile keys are paths relative to cwd, so they move with OUT_DIR. This
    // build call has one entry point, so its only non sourcemap output is the
    // bundle we just asked for.
    const outputFile = Object.entries(result.metafile.outputs)
      .find(([key]) => key.endsWith('.mjs'))[1];
    const size = await formatBundle(outfile);
    stats.bundles[name] = {
      size,
      sizeKB: (size / 1024).toFixed(2),
      exports: outputFile.exports.length,
    };
    stats.totalSize += size;
    stats.inputs = Math.max(stats.inputs, Object.keys(result.metafile.inputs).length);

    console.log(`  ${name}.mjs: ${stats.bundles[name].sizeKB} KB (${outputFile.exports.length} exports)`);
  }

  stampBuildId(Object.keys(entryPoints));

  // The unified dist/hooks.mjs bundle was removed with src/index.ts (dead-hook
  // triage 2026-07-15): the runtime loads only the split bundles via
  // bin/run-hook.mjs, and the monolith's sole consumer was the never-invoked
  // bin/decision-history.mjs CLI.

  const buildTimeMs = Date.now() - startTime;
  stats.totalSizeKB = (stats.totalSize / 1024).toFixed(2);
  stats.avgBundleSizeKB = (stats.totalSize / Object.keys(entryPoints).length / 1024).toFixed(2);

  writeFileSync(join(OUT_DIR, 'bundle-stats.json'), JSON.stringify(stats, null, 2));

  console.log(`\nBuild complete in ${buildTimeMs}ms`);
  console.log(`Split bundles: ${stats.totalSizeKB} KB (${Object.keys(entryPoints).length} bundles)`);
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  if (isWatch) {
    // Watch mode rebuilds the same split bundles the runtime loads — the old
    // "unified bundle for simplicity" watched src/index.ts, which is gone.
    const ctx = await context({
      ...commonBuildOptions,
      entryPoints,
      outdir: OUT_DIR,
      outExtension: { '.js': '.mjs' },
      banner: {
        js: `// OrchestKit Hooks - Development Build
`,
      },
    });
    await ctx.watch();
    console.log('Watching for changes...');
  } else {
    await buildSplitBundles();
  }
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
