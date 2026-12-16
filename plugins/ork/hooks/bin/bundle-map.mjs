/**
 * Which dist bundle holds a hook, and which build a bundle came from.
 *
 * bin/run-hook.mjs and scripts/check-committed-bundles.mjs both import this file, so the
 * runner and the committed-bundle check read one prefix map (by construction, one module).
 * src/__tests__/registry.test.ts asserts each handler id is in the entry map of its first
 * candidate bundle.
 */

import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Hook name prefix to the bundles that may hold it, in order. The review gate has its own
 * bundle (skill.mjs), so pretool.mjs keeps room under the 256 KiB per-file line. A dist built
 * before that split carries the gate inside pretool.mjs, so pretool is the fallback. A
 * pretool.mjs built after the split has no gate handler, so a dist without skill.mjs still
 * fails closed (security hook with no handler).
 */
export const BUNDLES_OF = Object.freeze({
  pretool: Object.freeze(['pretool']),
  posttool: Object.freeze(['posttool']),
  skill: Object.freeze(['skill', 'pretool']),
  // The elicitation guard ships inside the pretool bundle.
  elicitation: Object.freeze(['pretool']),
});

/** The bundles a hook name may load from, in order (empty when the prefix has no bundle). */
export function bundleCandidates(hookName) {
  return BUNDLES_OF[String(hookName).split('/')[0]] ?? [];
}

/** The build id line esbuild.config.mjs stamps as the second line of every bundle. */
export const BUILD_ID_RE = /^\/\/ ork-build-id: ([0-9a-f]{16,64})$/m;

/** The build id stamped in a bundle file, or null when it carries none (built before stamping). */
export function readBuildId(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return BUILD_ID_RE.exec(buf.toString('utf8', 0, n))?.[1] ?? null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The bundle a hook loads from dir: the first candidate present, else the first candidate
 * (or null when the prefix has none). `conflict` is set when two or more candidates are
 * present and their build ids differ: a skill.mjs left over from another build would
 * otherwise shadow a newer pretool.mjs. When no present candidate carries an id (a dist
 * built before ids were stamped) there is no conflict, so old dists load as before.
 */
export function pickBundle(hookName, dir) {
  const names = bundleCandidates(hookName);
  const present = names.filter((name) => existsSync(join(dir, `${name}.mjs`)));
  const name = present[0] ?? names[0] ?? null;
  if (present.length < 2) return { name, conflict: null };
  const ids = present.map((n) => readBuildId(join(dir, `${n}.mjs`)));
  if (ids.every((id) => id === null) || ids.every((id) => id === ids[0])) return { name, conflict: null };
  const conflict = present.map((n, i) => `${n}.mjs ${ids[i] ?? '(no build id)'}`).join(', ');
  return { name, conflict };
}
