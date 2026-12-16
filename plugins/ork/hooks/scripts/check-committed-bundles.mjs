#!/usr/bin/env node

/**
 * Manifest-to-bundle check: every handler a hooks.json registers must exist in
 * the bundle that ships beside it.
 *
 * Why: the runner treats a missing handler as "nothing to do". A manifest that
 * names a handler the committed bundle lacks is a guard that is registered and
 * silently off. The `ork-alpha` channel installs plugins/ork straight from main,
 * so the committed manifest and the committed bundles must agree at every commit.
 *
 * Reads plugins/<name>/hooks/hooks.json and plugins/<name>/hooks/dist/*.mjs (the
 * COMMITTED files, no rebuild), and the source manifest src/hooks/hooks.json
 * against src/hooks/dist when that directory exists. Handlers a skill registers
 * in its own frontmatter (skills/<name>/SKILL.md beside the hooks dir) count too.
 * In CI it runs right after checkout, before any build or artifact download, so
 * it reads what is committed. Exits 1 and names every
 * handler that is registered but absent.
 *
 * Usage: node scripts/check-committed-bundles.mjs [pluginHooksDir ...]
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pickBundle } from '../bin/bundle-map.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');

// The bundles a hook name may load from, in order, and which one loads: bin/bundle-map.mjs, the
// module the runner imports too (by construction, one map). The runner loads the first one
// present, so this check does too: a dist built before the review gate got its own skill.mjs
// still carries it in pretool.mjs.

/** Handler ids a hooks.json dispatches: the last arg after run-hook.mjs. */
export function handlerIds(manifest) {
  const ids = new Set();
  for (const groups of Object.values(manifest.hooks ?? {})) {
    for (const group of groups) {
      for (const hook of group.hooks ?? []) {
        const args = hook.args ?? [];
        const at = args.findIndex((a) => String(a).endsWith('run-hook.mjs'));
        if (at >= 0 && args[at + 1]) ids.add(String(args[at + 1]));
      }
    }
  }
  return [...ids];
}

/** Handler ids a skill registers in its own frontmatter (skills/<name>/SKILL.md beside the hooks dir). */
export function skillHandlerIds(skillsDir) {
  const ids = new Set();
  if (!existsSync(skillsDir)) return [];
  for (const e of readdirSync(skillsDir, { withFileTypes: true })) {
    const file = join(skillsDir, e.name, 'SKILL.md');
    if (!e.isDirectory() || !existsSync(file)) continue;
    const front = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(file, 'utf8'));
    for (const m of (front?.[1] ?? '').matchAll(/run-hook\.mjs\s+([\w/-]+)/g)) ids.add(m[1]);
  }
  return [...ids];
}

async function check(hooksDir) {
  const manifestPath = join(hooksDir, 'hooks.json');
  const distDir = join(hooksDir, 'dist');
  const problems = [];
  const fromManifest = handlerIds(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const ids = [...new Set([...fromManifest, ...skillHandlerIds(join(hooksDir, '..', 'skills'))])];
  if (fromManifest.length === 0) problems.push(`${manifestPath}: no handlers found (the check would pass on nothing)`);
  const loaded = new Map();
  for (const id of ids) {
    const { name: bundle, conflict } = pickBundle(id, distDir);
    if (!bundle) {
      problems.push(`${manifestPath}: ${id} has no bundle mapping`);
      continue;
    }
    if (conflict) {
      problems.push(`${distDir}: bundles for ${id} come from different builds (${conflict}); the runner blocks it`);
      continue;
    }
    const file = join(distDir, `${bundle}.mjs`);
    if (!existsSync(file)) {
      problems.push(`${file}: bundle missing, needed by ${id}`);
      continue;
    }
    if (!loaded.has(file)) loaded.set(file, await import(pathToFileURL(file).href));
    if (typeof loaded.get(file).hooks?.[id] !== 'function') problems.push(`${file}: no handler for ${id} (registered in ${manifestPath})`);
  }
  return { ids, problems };
}

async function main(argv) {
  const given = argv;
  const targets = given.length > 0 ? given.map((d) => resolve(d)) : [];
  if (given.length === 0) {
    const pluginsDir = join(repoRoot, 'plugins');
    if (existsSync(pluginsDir)) {
      for (const e of readdirSync(pluginsDir, { withFileTypes: true })) {
        const manifest = join(pluginsDir, e.name, 'hooks', 'hooks.json');
        // Only manifests that dispatch through run-hook.mjs have bundles to match (ork-codex has its own runner).
        if (e.isDirectory() && existsSync(manifest) && handlerIds(JSON.parse(readFileSync(manifest, 'utf8'))).length > 0) {
          targets.push(join(pluginsDir, e.name, 'hooks'));
        }
      }
    }
    if (existsSync(join(repoRoot, 'src', 'hooks', 'dist'))) targets.push(join(repoRoot, 'src', 'hooks'));
  }
  if (targets.length === 0) {
    console.error('check-committed-bundles: no hooks directory found (the check would pass on nothing)');
    return 1;
  }

  let failed = false;
  for (const dir of targets) {
    const { ids, problems } = await check(dir);
    if (problems.length > 0) {
      failed = true;
      for (const p of problems) console.error(`FAIL ${p}`);
    } else {
      console.log(`ok ${dir}: ${ids.length} handlers, all present in the shipped bundles`);
    }
  }
  return failed ? 1 : 0;
}

// Run only when executed, so a test can import the helpers. realpath both
// sides: import.meta.url is resolved through symlinks, argv[1] is what the
// caller typed, and a missed compare would exit 0 having checked nothing. For
// the same reason a path that cannot be resolved throws: it must not read as
// "imported" and skip the check.
function isMainModule() {
  if (!process.argv[1]) return false;
  const self = realpathSync(fileURLToPath(import.meta.url));
  try {
    return realpathSync(process.argv[1]) === self;
  } catch (err) {
    throw new Error(`check-committed-bundles: cannot resolve ${process.argv[1]}, so cannot tell whether to run: ${err.message}`);
  }
}

if (isMainModule()) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (err) {
    console.error(`FAIL check-committed-bundles: ${String(err?.message ?? err).split('\n')[0]}`);
    process.exit(1);
  }
}
