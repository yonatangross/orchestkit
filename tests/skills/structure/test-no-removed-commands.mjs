#!/usr/bin/env node
// ============================================================================
// No live reference to a removed or merged /ork: command (2026-12-11 skill cut)
// ============================================================================
// The cut removed 7 skills and merged 9 into kept skills, so 16 slash commands
// stopped existing. A live instruction that still says `/ork:performance` sends a
// reader (or a loop recipe, or the demo gallery's copy button) to nothing.
//
// Fails if any tracked file outside the history allowlist names `ork:<name>` for
// one of the 16 names, or if a loop recipe names a worker (prefixed or bare) that
// is not a live skill. The demo project also advertises commands without the
// prefix (`/explore` on a slide, `skillName: "explore"` in a composition), so
// under orchestkit-demos/ those two forms are findings too. History records (changelogs, dated audits, old Lab pages,
// the generated removal notice) keep the old names on purpose.
//
// Usage: node tests/skills/structure/test-no-removed-commands.mjs
// ============================================================================
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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

// Paths that record history, not instructions. A trailing slash is a directory,
// anything else is one exact file. Keep this list short, and name a file rather
// than its folder: a prefix match hides every future live file beside it.
const HISTORY = [
  'CHANGELOG.md',
  'src/REMOVED.md',
  'scripts/removed-replacements.json',
  'docs/audits/',
  'docs/site/public/lab/', // dated Lab pages
  'docs/site/lab-manifest/',
  'docs/site/lib/generated/changelog-data.ts',
  'docs/site/content/docs/changelog/',
  'docs/playgrounds/', // dated playground pages
  // Fixture data and dated comments in tests that already named the old command.
  'tests/fixtures/',
  'tests/skills/structure/test-no-removed-commands.mjs', // this guard names the removed commands
  'tests/skills/structure/test-reference-skill-fork.sh', // cites the incident in a comment
  'tests/integration/test-cc-triage.sh', // dated issue comment
  'tests/evals/skills/doctor-reload-plugins-auto-deps.eval.yaml', // dated review comment
  'docs/site/__tests__/site-command-drift.test.ts', // cites the 2026-12-05 audit
  'scripts/check-readme-commands.mjs', // cites the #3183 incident
  '.github/workflows/plugin-validation.yml', // cites the #3183 incident in a comment
];
// Files that are history only from a marker line on. Before the marker the file
// is live documentation and is checked like any other.
const HISTORY_FROM = {
  'src/hooks/README.md': /^## Registry changelog\b/,
};
// Branch playground dirs are dated PR records: docs/<type>--<slug>/.
const PLAYGROUND = /^docs\/[a-z0-9]+--[^/]+\//;

export function isHistoryPath(file) {
  if (PLAYGROUND.test(file)) return true;
  return HISTORY.some((h) => (h.endsWith('/') ? file.startsWith(h) : file === h));
}

/** First 1-based line where a HISTORY_FROM file turns into history, else Infinity. */
export function historyStartLine(file, text) {
  const marker = HISTORY_FROM[file];
  if (!marker) return Infinity;
  const i = text.split('\n').findIndex((l) => marker.test(l));
  return i === -1 ? Infinity : i + 1;
}

// Every name is a lowercase slug, so it is a literal in the regex: no escaping needed.
for (const n of REMOVED) {
  if (!/^[a-z][a-z0-9-]*$/.test(n)) throw new Error(`not a skill slug: ${n}`);
}
const names = REMOVED.join('|');
const pattern = `ork:(${names})([^a-z0-9-]|$)`;

// ---- demo commands ---------------------------------------------------------
// Only the demo tree: elsewhere `/performance` or `/explore` is a URL or a path.
// A `/` glued to a path segment (`src/skills/x`, `.../performance`) is not a command.
// A colour code before it is not a path: `${C}/explore${N}`, `\033[36m/explore`.
const demoPattern =
  `(^|[^A-Za-z0-9_./-]|\\[[0-9;]*m)/(${names})([^a-z0-9/_.-]|$)` +
  `|skillName: *["'](${names})["']`;

// ---- recipe workers --------------------------------------------------------
// A loop recipe names the skill that runs each pass. Some write `/ork:cover`,
// some a bare `cover`, so a bare name must resolve to a live skill too: a bare
// `dream` or `explore` sends the reader to nothing just like `/ork:explore`.
const SLUG = /^[a-z][a-z0-9-]*$/;

/** Backtick tokens of a worker cell, as skill names. Flags and non-skill words are skipped. */
function workerNames(cell) {
  const out = [];
  for (const m of cell.matchAll(/`([^`]+)`/g)) {
    const first = m[1].trim().split(/\s+/)[0].replace(/^\/?(ork:)?/, '');
    if (SLUG.test(first)) out.push(first);
  }
  return out;
}

/** Worker cells of one markdown text: a column headed "Worker", and **Worker:** / **Backs each pass:** lines. */
export function workerCells(text) {
  const cells = [];
  const lines = text.split('\n');
  let col = -1;
  lines.forEach((line, i) => {
    if (!line.trimStart().startsWith('|')) { col = -1; return; }
    const row = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const header = row.findIndex((c) => /^(ork\s+)?worker(\s+skill)?$/i.test(c));
    if (col === -1 && header !== -1) { col = header; return; }
    if (col !== -1 && col < row.length && !/^[-: ]+$/.test(row[col])) cells.push({ line: i + 1, cell: row[col] });
  });
  lines.forEach((line, i) => {
    const m = line.match(/\*\*(?:Worker|Backs each pass):\*\*([^*]*)/);
    if (m) cells.push({ line: i + 1, cell: m[1] });
  });
  return cells;
}

/** Findings for one text: `{line, name, why}` for each worker that is removed or not a skill. */
export function badWorkers(text, skillExists) {
  const bad = [];
  for (const { line, cell } of workerCells(text)) {
    for (const name of workerNames(cell)) {
      if (REMOVED.includes(name)) bad.push({ line, name, why: 'removed or merged skill' });
      else if (!skillExists(name)) bad.push({ line, name, why: 'no such skill' });
    }
  }
  return bad;
}

const sh = (args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
    return '';
  }
};

const skillExists = (n) => existsSync(join(ROOT, 'src', 'skills', n, 'SKILL.md'));

function selfCheck() {
  const fails = [];
  const want = (ok, what) => { if (!ok) fails.push(what); };
  // history narrowing
  want(isHistoryPath('CHANGELOG.md'), 'CHANGELOG.md is history');
  want(!isHistoryPath('CHANGELOG.md.bak'), 'a file that merely starts with a history name is live');
  want(!isHistoryPath('tests/unit/test-new.sh'), 'a new test file is live');
  want(!isHistoryPath('orchestkit-demos/src/components/configs/doctor-demo.ts'), 'the Doctor demo is live');
  want(!isHistoryPath('src/hooks/README.md'), 'the hooks README is not wholly history');
  const readme = '# Hooks\n\nlive text\n\n## Registry changelog (archived)\n\nold text\n';
  want(historyStartLine('src/hooks/README.md', readme) === 5, 'README history starts at the changelog heading');
  want(historyStartLine('src/hooks/README.md', '# Hooks\nno changelog\n') === Infinity, 'README without the heading is all live');
  want(historyStartLine('src/other.md', readme) === Infinity, 'other files are all live');
  // bare demo commands
  const demo = new RegExp(demoPattern);
  want(demo.test('  { cmd: "/explore", desc: "x" },'), 'a bare removed command is a finding');
  want(demo.test('# Scene 1: /configure (3-7s)'), 'a bare removed command in a comment is a finding');
  want(demo.test('skillName: "demo-producer",'), 'a removed skillName is a finding');
  want(demo.test('echo -e "  Try: ${C}/explore${N}"'), 'a command after a colour variable is a finding');
  want(demo.test('echo -e "\\033[36m/explore\\033[0m"'), 'a command after an ANSI code is a finding');
  want(!demo.test('import x from "src/skills/explore";'), 'a path segment is not a command');
  want(!demo.test('  { cmd: "/setup", desc: "x" },'), 'a live command passes');
  // recipe workers
  const table = '| Recipe | Use when | Worker |\n|---|---|---|\n| a | b | `cover` |\n| c | d | `memory dream` |\n| e | f | fixer agent |\n';
  want(badWorkers(table, skillExists).length === 0, 'live bare and prefixed workers pass');
  want(badWorkers(table.replace('`cover`', '`explore`'), skillExists)[0]?.name === 'explore', 'a bare removed worker is a finding');
  want(badWorkers(table.replace('`cover`', '`/ork:explore`'), skillExists)[0]?.name === 'explore', 'a prefixed removed worker is a finding');
  want(badWorkers(table.replace('`cover`', '`no-such-skill`'), skillExists)[0]?.why === 'no such skill', 'a bare unknown worker is a finding');
  want(badWorkers('**Worker:** `/ork:verify --streak=3`\n**Backs each pass:** `dream` · **Signal:** x\n', skillExists).map((b) => b.name).join() === 'dream', 'label lines are checked and flags are skipped');
  want(badWorkers('| Name | Notes |\n|---|---|\n| x | `explore` |\n', skillExists).length === 0, 'a table with no Worker column is not a recipe');
  return fails;
}

const fails = selfCheck();
if (fails.length > 0) {
  console.log('FAIL: guard self-check');
  for (const f of fails) console.log(`  expected: ${f}`);
  process.exit(1);
}

const hits = [];
for (const line of sh(['grep', '-nIE', pattern]).split('\n').filter(Boolean)) {
  const [file, num] = line.split(':', 2);
  if (isHistoryPath(file)) continue;
  if (HISTORY_FROM[file]) {
    const start = historyStartLine(file, readFileSync(join(ROOT, file), 'utf8'));
    if (Number(num) >= start) continue;
  }
  hits.push(line);
}

for (const line of sh(['grep', '-nIE', demoPattern, '--', 'orchestkit-demos']).split('\n').filter(Boolean)) {
  if (!hits.includes(line)) hits.push(line);
}

// Recipe workers: every tracked markdown file under src/.
const workerHits = [];
for (const file of sh(['ls-files', '--', 'src/*.md']).split('\n').filter(Boolean)) {
  for (const b of badWorkers(readFileSync(join(ROOT, file), 'utf8'), skillExists)) {
    workerHits.push(`${file}:${b.line}: worker \`${b.name}\` is a ${b.why}`);
  }
}

console.log('==========================================');
console.log('  no live /ork: command for a removed skill');
console.log('==========================================');
console.log(`  names checked: ${REMOVED.length}`);
const all = [...hits, ...workerHits];
if (all.length > 0) {
  for (const h of all) console.log(`  ${h.slice(0, 220)}`);
  console.log(`\nFAIL: ${all.length} live reference(s) to a removed or merged /ork: command or a recipe worker that does not exist.`);
  console.log('  Point each one at the surviving skill or mode, or delete it.');
  process.exit(1);
}
console.log('\nPASS: no live reference to a removed or merged /ork: command.');
