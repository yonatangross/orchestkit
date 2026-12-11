/**
 * Files that may declare a `targets:` floor: every src/skills/<skill>/SKILL.md, plus
 * every src/skills/<skill>/references/<mode>/guide.md. A merged skill keeps its
 * floors in its guide (the 2026-12-11 skill cut moved testing-e2e under cover), and
 * the standards gate keeps that house key out of the SKILL.md. Both
 * scripts/check-labs-versions.mjs and tests/skills/structure/test-targets-floor-agreement.mjs
 * read this one list, so they agree by construction.
 */
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** @returns {{label: string, path: string}[]} label is `<skill>` or `<skill>/<mode>`. */
export function skillFloorFiles(skillsDir) {
  const out = [];
  for (const dir of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const skillMd = join(skillsDir, dir.name, 'SKILL.md');
    if (!existsSync(skillMd)) continue;
    out.push({ label: dir.name, path: skillMd });
    const refs = join(skillsDir, dir.name, 'references');
    if (!existsSync(refs)) continue;
    for (const sub of readdirSync(refs, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const guide = join(refs, sub.name, 'guide.md');
      if (existsSync(guide)) out.push({ label: `${dir.name}/${sub.name}`, path: guide });
    }
  }
  return out;
}

/** Library/version pairs from the `targets:` block of a file's YAML frontmatter. */
export function declaredTargets(md) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(md);
  if (!fm) return [];
  // fm[1] stops before the closing ---, so its last line has no newline: add one, or a
  // targets block that ends the frontmatter loses its last version line.
  const block = /^targets:\s*\n((?:[ \t]+.*\n)+)/m.exec(`${fm[1]}\n`);
  if (!block) return [];
  const out = [];
  const re = /-\s*library:\s*"?([A-Za-z0-9@/._-]+)"?\s*\n\s*version:\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(block[1])) !== null) out.push({ library: m[1], version: m[2] });
  return out;
}

export function readDeclaredTargets(path) {
  return declaredTargets(readFileSync(path, 'utf8'));
}
