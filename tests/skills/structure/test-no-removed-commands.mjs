#!/usr/bin/env node
// ============================================================================
// No live reference to a removed or merged /ork: command (2026-12-11 skill cut)
// ============================================================================
// The cut removed 7 skills and merged 9 into kept skills, so 16 slash commands
// stopped existing. A live instruction that still says `/ork:performance` sends a
// reader (or a loop recipe, or the demo gallery's copy button) to nothing.
//
// Fails if any tracked file outside the history allowlist names `ork:<name>` for
// one of the 16 names. History records (changelogs, dated audits, old Lab pages,
// the generated removal notice) keep the old names on purpose.
//
// Usage: node tests/skills/structure/test-no-removed-commands.mjs
// ============================================================================
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const REMOVED = [
  // cut
  'demo-producer', 'dream', 'explore', 'performance', 'product-frameworks',
  'release-sync', 'web-research-workflow',
  // merged into a kept skill
  'configure', 'design-context-extract', 'distributed-systems', 'emulate-seed',
  'mcp-visual-output', 'prd-to-goal', 'swarm-migrate', 'telemetry-inspect', 'testing-e2e',
];

// Paths that record history, not instructions. Keep this list short.
const HISTORY = [
  'CHANGELOG.md',
  'src/REMOVED.md',
  'src/hooks/README.md', // dated registry changelog
  'scripts/removed-replacements.json',
  'docs/audits/',
  'docs/site/public/',
  'docs/site/lab-manifest/',
  'docs/site/lib/generated/changelog-data.ts',
  'docs/site/lib/generated/release-notes',
  'docs/site/content/docs/changelog',
  'evals/calibration/',
  '.claude/agent-memory/',
  'tests/', // tests and fixtures name removed commands as data or in dated comments
  'docs/site/__tests__/',
  'docs/playgrounds/', // dated playground pages
  'orchestkit-demos/', // sources of already rendered demo videos
  'scripts/check-readme-commands.mjs', // cites the #3183 incident
  '.github/workflows/plugin-validation.yml', // cites the #3183 incident in a comment
];
// Branch playground dirs are dated PR records: docs/<type>--<slug>/.
const PLAYGROUND = /^docs\/[a-z0-9]+--[^/]+\//;

// Every name is a lowercase slug, so it is a literal in the regex: no escaping needed.
for (const n of REMOVED) {
  if (!/^[a-z][a-z0-9-]*$/.test(n)) throw new Error(`not a skill slug: ${n}`);
}
const names = REMOVED.join('|');
const pattern = `ork:(${names})([^a-z0-9-]|$)`;

let out = '';
try {
  out = execFileSync('git', ['grep', '-nIE', pattern], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
} catch (e) {
  if (e.status !== 1) throw e; // 1 = no match
}

const hits = out
  .split('\n')
  .filter(Boolean)
  .filter((line) => {
    const file = line.split(':', 1)[0];
    if (PLAYGROUND.test(file)) return false;
    return !HISTORY.some((h) => (h.endsWith('/') ? file.startsWith(h) : file === h || file.startsWith(h)));
  });

console.log('==========================================');
console.log('  no live /ork: command for a removed skill');
console.log('==========================================');
console.log(`  names checked: ${REMOVED.length}`);
if (hits.length > 0) {
  for (const h of hits) console.log(`  ${h.slice(0, 220)}`);
  console.log(`\nFAIL: ${hits.length} live reference(s) to a removed or merged /ork: command.`);
  console.log('  Point each one at the surviving skill or mode, or delete it.');
  process.exit(1);
}
console.log('\nPASS: no live reference to a removed or merged /ork: command.');
