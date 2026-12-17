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
export const BUILD_ID_RE = /^\/\/ ork-build-id: ([0-9a-f]{16})$/;

/** The first line that starts the build id marker, readable or not. Only this line is judged. */
const BUILD_ID_MARKER_RE = /^\/\/ ork-build-id:.*$/m;

/** How much of a bundle is read for the id; a build writes it in the first 200 bytes. */
const HEADER_BYTES = 4096;

/** What readBuildId returns for a marker line it cannot parse. Never equal to a real (hex) id. */
export const UNREADABLE_BUILD_ID = '(unreadable)';

/**
 * The build id stamped in a bundle file; null when it carries no marker line at all (built
 * before stamping); UNREADABLE_BUILD_ID when the marker line is there but is not a valid id
 * (truncated, edited, wrong length). A damaged line is not the same as no line.
 */
export function readBuildId(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEADER_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.toString('utf8', 0, n);
    // A full buffer may end inside a line: judge whole lines only.
    const head = n < buf.length ? text : text.slice(0, text.lastIndexOf('\n') + 1);
    const line = BUILD_ID_MARKER_RE.exec(head)?.[0];
    if (line === undefined) return null;
    return BUILD_ID_RE.exec(line)?.[1] ?? UNREADABLE_BUILD_ID;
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
 * otherwise shadow a newer pretool.mjs. When no present candidate carries an id line (a dist
 * built before ids were stamped) there is no conflict, so old dists load as before. A
 * candidate whose id line is present but unreadable is always a conflict: two damaged lines
 * must not compare as equal.
 */
export function pickBundle(hookName, dir) {
  const names = bundleCandidates(hookName);
  const present = names.filter((name) => existsSync(join(dir, `${name}.mjs`)));
  const name = present[0] ?? names[0] ?? null;
  if (present.length < 2) return { name, conflict: null };
  const ids = present.map((n) => readBuildId(join(dir, `${n}.mjs`)));
  const damaged = ids.includes(UNREADABLE_BUILD_ID);
  if (!damaged && (ids.every((id) => id === null) || ids.every((id) => id === ids[0]))) return { name, conflict: null };
  const conflict = present.map((n, i) => `${n}.mjs ${ids[i] === UNREADABLE_BUILD_ID ? '(unreadable build id)' : (ids[i] ?? '(no build id)')}`).join(', ');
  return { name, conflict };
}
