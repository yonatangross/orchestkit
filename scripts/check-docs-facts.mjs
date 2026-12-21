#!/usr/bin/env node
/**
 * check-docs-facts.mjs: fail CI when a page states a component count by hand.
 *
 * Why the rule is inverted: #5535 tried to recognise WRONG counts in prose with patterns
 * (model split, "N of M agents grant context7"). It needed six review rounds and #5558 found
 * three more shapes it misread. Prose parsing does not converge. So governed pages state no
 * count at all: they render one from the facts module (scripts/lib/site-facts.js) through
 * <Count k="..." /> on the site, or a stamped <!--ork:KEY-->N<!--/ork--> marker in README.md.
 *
 * Checks, in order:
 *  1. The facts compute (bin/count-hooks.sh, the hooks.json description and the per-event
 *     entries agree) and the generated copy docs/site/lib/generated/site-facts.ts is current.
 *  2. GOVERNED files: no count literal at all (scripts/lib/count-literals.mjs: a bare integer
 *     within three words before, or two after, of skill/agent/hook/event, or before a model
 *     tier). Exempt: code fences, inline code digits, stamped markers, and a line carrying
 *     `docs-facts-ignore: <reason>`. A bare marker with no reason fails.
 *  3. Every other hand-written docs page: a ratchet. configs/docs-facts-baseline.json holds the
 *     literal count per page still to wire; a page may not go above it, and must lower it when
 *     it goes below (run with --update-baseline). Check values even at constant size.
 *  4. README.md stamped markers hold the fact value.
 *  5. Two prose patterns survive, on every hand-written page, because no lexical ban can
 *     cover them: the Claude Code floor (a version appears legitimately in history, so only
 *     the floor-claim shapes are checked) and the "N skills, M agents, K hooks" triple.
 *  6. The marketplace description names no commands (the plugin ships none).
 *
 *  Exempt from 2 and 5: findings on the lines of the README.md What's New block, and only when
 *  README.md holds the exact text scripts/stamp-whats-new.mjs renders from CHANGELOG.md
 *  (generatedBlock), once, as whole lines. The file itself is scanned unchanged. Those counts
 *  are release history ("cut the catalog to 35 skills"), not live claims.
 *
 *  7. The agent memory matrix page (agents/memory-scopes.mdx, #3132) row by row against each
 *     agent's `memory:` value, and its tally line against the real split.
 *  8. EVERY live surface (#5827): the default is scan, not skip. All text files under the root
 *     are read for catalog-total phrasing ("N agents", "N hooks", "N wrappers", "starter N")
 *     and each number is compared with the tree. The only way out is the explicit
 *     EXCLUDED list in scripts/lib/count-literals.mjs (history, frozen fixtures, copies) or a
 *     line marked `docs-facts-ignore: <reason>`. Generated pages are not excluded: they are
 *     rebuilt from the tree, so a stale count there means the build was not run.
 *
 * Usage: node scripts/check-docs-facts.mjs [--root <dir>] [--update-baseline]
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_BYTES, expectedFrom, hasIgnoreReason, literalsInText, scanTree, staleClaimsInText, starterSizeOf } from './lib/count-literals.mjs';
import { generatedBlock } from './stamp-whats-new.mjs';

const require = createRequire(import.meta.url);
const { computeFacts, flatFacts } = require('./lib/site-facts.js');
const { starterSkills } = require('./lib/library-hosts.js');
const { render, OUT_REL } = require('./generate-site-facts.js');

const argv = process.argv.slice(2);
const rootArg = argv.indexOf('--root');
const ROOT = rootArg >= 0 ? path.resolve(argv[rootArg + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UPDATE = argv.includes('--update-baseline');

const DOCS_REL = 'docs/site/content/docs';
const GENERATED_DOCS = ['reference', 'skills/by-category'].map((d) => `${DOCS_REL}/${d}`);
const BASELINE_REL = 'configs/docs-facts-baseline.json';

// Files that state no count by hand. Grow this list as pages are wired; never shrink it.
export const GOVERNED = [
  `${DOCS_REL}/agents/overview.mdx`,
  `${DOCS_REL}/agents/writing-agents.mdx`,
  `${DOCS_REL}/hooks/overview.mdx`,
  `${DOCS_REL}/hooks/lifecycle-hooks.mdx`,
  `${DOCS_REL}/hooks/spotlights/unified-dispatchers.mdx`,
  `${DOCS_REL}/foundations/mcp-servers.mdx`,
  `${DOCS_REL}/troubleshooting/faq.mdx`,
  `${DOCS_REL}/getting-started/claude-code/index.mdx`,
  `${DOCS_REL}/getting-started/configuration.mdx`,
  'README.md',
  // Skill sources are copied into generated MDX, where a stamp marker would break, so they
  // point at the live count instead of typing it. These four carried the context7 claim.
  'src/skills/doctor/references/mcp-version-matrix.md',
  'src/skills/setup/references/configure/references/mcp-config.md',
  'src/skills/setup/references/stack-skill-mapping.md',
  'src/skills/setup/rules/mcp-server-verification.md',
];

const errors = [];
const fail = (msg) => errors.push(msg);
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// The README.md What's New block is written by scripts/stamp-whats-new.mjs from CHANGELOG.md, so
// its counts are release history. The file is always scanned whole and unchanged (rewriting it
// could open or close a code fence and hide what follows); only findings on the lines of the
// block are dropped. The block is the exact text that script would write now: generatedBlock()
// renders it from this tree's CHANGELOG.md, and it counts only when README.md holds it byte for
// byte, exactly once, as whole lines (a newline or file edge on both sides, so nothing can share
// its first or last line). A hand-made, edited, stale or forged region between look-alike
// markers differs from the render and gets no exemption. CRLF is read as LF for the match (a
// Windows checkout with core.autocrlf=true); dropping a CR keeps every line number.
const WHATS_NEW_FILE = 'README.md';
const CHANGELOG_REL = 'CHANGELOG.md';
const lf = (t) => t.replace(/\r\n/g, '\n');
let whatsNewSpanCache;
function whatsNewSpan() {
  if (whatsNewSpanCache !== undefined) return whatsNewSpanCache;
  whatsNewSpanCache = null;
  if (!existsSync(path.join(ROOT, WHATS_NEW_FILE)) || !existsSync(path.join(ROOT, CHANGELOG_REL))) return null;
  const block = generatedBlock(lf(read(CHANGELOG_REL)));
  if (!block) return null;
  const text = lf(read(WHATS_NEW_FILE));
  const at = text.indexOf(block);
  if (at === -1 || text.indexOf(block, at + 1) !== -1) return null;
  const end = at + block.length;
  if ((at > 0 && text[at - 1] !== '\n') || (end < text.length && text[end] !== '\n')) return null;
  const first = text.slice(0, at).split('\n').length; // 1-based line of the opener
  whatsNewSpanCache = [first, first + block.split('\n').length - 1];
  return whatsNewSpanCache;
}
// True when a finding on line `line` (1-based) of `rel` sits inside the generated block.
function inWhatsNew(rel, line) {
  if (rel !== WHATS_NEW_FILE) return false;
  const span = whatsNewSpan();
  return Boolean(span) && line >= span[0] && line <= span[1];
}

// ── 1. Facts ──────────────────────────────────────────────────────────────────
let facts;
try {
  facts = computeFacts(ROOT);
} catch (e) {
  console.error(`check-docs-facts: ${e.message}`);
  process.exit(1);
}
const flat = flatFacts(facts);
if (!existsSync(path.join(ROOT, OUT_REL)) || read(OUT_REL) !== render(facts)) {
  fail(`${OUT_REL} is stale: run node scripts/generate-site-facts.js (npm run build does it)`);
}

// ── 2. Governed files: no literal ─────────────────────────────────────────────
let scanned = 0;
for (const rel of GOVERNED) {
  if (!existsSync(path.join(ROOT, rel))) {
    fail(`${rel}: governed file is missing (moved? update GOVERNED in scripts/check-docs-facts.mjs)`);
    continue;
  }
  scanned++;
  for (const l of literalsInText(read(rel))) {
    if (inWhatsNew(rel, l.line)) continue;
    if (l.kind === 'bare-marker') {
      fail(`${rel}:${l.line}: docs-facts-ignore needs a reason: \`docs-facts-ignore: <why>\``);
    } else {
      fail(`${rel}:${l.line}:${l.col}: hand-typed count "${l.snippet}". Render it (<Count k="..." />, or a README <!--ork:KEY--> marker); keys: node scripts/lib/site-facts.js`);
    }
  }
}

// ── 3. Ratchet on the pages not wired yet ─────────────────────────────────────
function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(ROOT, p);
    if (GENERATED_DOCS.includes(rel) || e.name === 'node_modules') continue;
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.mdx')) yield rel;
  }
}
const handWritten = [...walk(path.join(ROOT, DOCS_REL))].sort();
if (handWritten.length === 0) fail(`${DOCS_REL}: no hand-written pages found; refusing to report a clean scan of nothing`);
const counts = {};
const starter = new Set(starterSkills(ROOT));
if (!starter.size) fail('Cannot read SKILLS_SH_STARTER in docs/site/lib/host-installs.ts');

// The lexical detector also finds workflow sizes, curated selections, dates,
// step numbers and token ranges. Pin those specific snippets, once per use.
// Updating the baseline never approves a changed value or a new exemption.
const nonTotals = {
  'agents/choosing-an-agent': ['5 Agents', '14 agents'],
  'agents/multi-agent-patterns': ['14 agents', 'agents across 3', '14 agents', 'agents | All 10',
    '5 Parallel Agents', '5 Parallel Agents', '4 Parallel Agents', '19 patterns, hooks',
    '3: Agent', 'agents, up to 5', 'skill, Pattern 9'],
  'cookbook/review-pr': ['Agent | N+1', 'agents complete (typically 30'],
  'cookbook/security-audit': ['2: Three Parallel Agents', 'agents complete (typically 2'],
  'foundations/agent-attribution': ['1. "Agents', '2. Per-Agent', '4 agents'],
  'foundations/choosing-a-plugin': ['0, every skill'],
  'foundations/overview': ['3 agents'],
  'getting-started/devin': ['Skills | 76', 'Skills | 76 of 107'],
  'getting-started/first-10-minutes': ['3: See Agents', '4: Try Multi-Agent', '3 command skills'],
  'guides/orchestkit-on-pi-codex-cursor': ['agent, September 2026'],
  'skills/skill-composition': ['2: Command + Parallel Agents', '4: Agent', '1-3 skills', '3 skills',
    'skills) | 500', 'skills) | 500-1,500', 'skill + references | 2,000', 'skill + references | 2,000-4,000',
    'agents | 10,000', 'agents | 10,000-30,000'],
  'skills/spotlights/implement': ['14 parallel agents', 'agents across 10', '5 Parallel Agents', '5 Parallel Agents', '4 Agents'],
  'skills/spotlights/review-pr': ['2: Skill', '19, hooks'],
  'skills/spotlights/verify': ['5 parallel agents', 'agents, nuanced 0', 'agents, nuanced 0-10', '5 agents', '2: Parallel Agent', '5 Agents'],
  'troubleshooting/hook-debugging': ['1: Verify Hooks', '3: Run the Hook'],
  'troubleshooting/index': ['2. Hooks', '3. Skills', '5. Agent', '7. Pre-Push Hook', 'Skills: declared 113'],
  'whats-new-v10': ['54). Install the skills', 'skills (beta.31', '171). The agents'],
};
for (const rel of handWritten) {
  if (GOVERNED.includes(rel)) continue;
  const page = rel.slice(DOCS_REL.length + 1, -4);
  const remaining = [...(nonTotals[page] ?? [])];
  delete nonTotals[page];
  const literals = literalsInText(read(rel));
  for (const l of literals) {
    if (l.kind === 'bare-marker') fail(`${rel}:${l.line}: docs-facts-ignore needs a reason`);
    if (!/^(skill|agent|hook)s?$/.test(l.noun)) continue;
    const index = remaining.indexOf(l.snippet);
    if (index >= 0) {
      remaining.splice(index, 1);
      continue;
    }
    const key = l.noun.replace(/s?$/, 's');
    let expected = flat[key];
    if (key === 'skills') {
      if (page === 'skills/command-skills') expected = /Reference Skills/.test(l.snippet) ? flat.references : flat.commands;
      if (page === 'skills/reference-skills') expected = flat.references;
      if (page === 'getting-started/skills-sh' || page === 'getting-started/superpowers') expected = starter.size;
    }
    if (l.value !== expected) fail(`${rel}:${l.line}: "${l.snippet}" disagrees with the tree (expected ${expected})`);
  }
  for (const snippet of remaining) fail(`${rel}: unused pin "${snippet}" in nonTotals`);
  const n = literals.length;
  if (n) counts[rel] = n;
}
for (const page of Object.keys(nonTotals)) fail(`${page}: unused pins for missing or governed page`);
if (UPDATE) {
  writeFileSync(path.join(ROOT, BASELINE_REL), `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`check-docs-facts: wrote ${BASELINE_REL} (${Object.keys(counts).length} pages, ${Object.values(counts).reduce((a, b) => a + b, 0)} literals)`);
}
const baseline = existsSync(path.join(ROOT, BASELINE_REL)) ? JSON.parse(read(BASELINE_REL)) : {};
for (const rel of Object.keys(baseline)) {
  if (GOVERNED.includes(rel)) fail(`${BASELINE_REL}: ${rel} is governed and may not carry a baseline`);
}
for (const [rel, n] of Object.entries(counts)) {
  const allowed = baseline[rel] ?? 0;
  if (n > allowed) {
    const first = literalsInText(read(rel)).map((l) => `${l.line}:"${l.snippet}"`).join(', ');
    fail(`${rel}: ${n} hand-typed counts, baseline allows ${allowed}. New counts render a fact (<Count k="..." />). Found at ${first}`);
  } else if (n < allowed) {
    fail(`${rel}: ${n} hand-typed counts, below its baseline of ${allowed}. Lower it: node scripts/check-docs-facts.mjs --update-baseline`);
  }
}
for (const [rel, allowed] of Object.entries(baseline)) {
  if (!(rel in counts) && !GOVERNED.includes(rel)) {
    fail(`${rel}: 0 hand-typed counts, baseline says ${allowed}. Drop it: node scripts/check-docs-facts.mjs --update-baseline`);
  }
}

// A <Count k="..." /> with an unknown key renders nothing, and tsc never sees MDX.
for (const rel of handWritten) {
  read(rel).split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/<Count k="([^"]+)"/g)) {
      if (!(m[1] in flat)) fail(`${rel}:${i + 1}: <Count k="${m[1]}" /> names no fact; keys: node scripts/lib/site-facts.js`);
    }
  });
}

// The install command is the source of truth for the starter size.
function checkStarter(rel, line, number) {
  const patterns = [
    /\bstarter(?: set of)? (\d+)\b(?=\s+(?:from|plus|skills?|as)\b|\s*[()]|[.,\]]|$)/gi,
    /^\| OpenCode \| (\d+) \|/gi,
  ];
  if (/skills\.sh/i.test(line)) patterns.push(/\bstart with (?:the )?(\d+)\b(?= below|,| skills?\b)/gi);
  for (const pattern of patterns) {
    for (const m of line.matchAll(pattern)) {
      if (Number(m[1]) !== starter.size) fail(`${rel}:${number}: "${m[0]}" should use starter size ${starter.size}`);
    }
  }
}
for (const rel of [
  'docs/site/lib/host-installs.ts',
  'docs/site/lib/host-support.ts',
  'docs/site/components/setup-wizard.tsx',
  ...handWritten,
]) {
  read(rel).split('\n').forEach((line, i) => {
    if (!hasIgnoreReason(line)) checkStarter(rel, line, i + 1);
  });
}

// ── 4. README stamped markers ─────────────────────────────────────────────────
// Short marker names used before the facts module existed.
const LEGACY = { 'hooks-global': 'hooks.global', 'hooks-agent': 'hooks.agent', 'hooks-skill': 'hooks.skill', invocable: 'skills.invocable', events: 'hooks.events' };
if (existsSync(path.join(ROOT, 'README.md'))) {
  const cursorCount = (dir, ext) => readdirSync(path.join(ROOT, 'plugins/ork/.cursor-plugin', dir))
    .filter((name) => name.endsWith(ext)).length;
  const rules = cursorCount('rules', '.mdc');
  const wrappers = cursorCount('commands', '.md');
  if (wrappers !== flat.commands) fail(`Cursor exports ${wrappers} wrappers for ${flat.commands} commands`);
  if (rules !== flat.rules) fail(`Cursor exports ${rules} rules for ${flat.rules} rule files in src/rules and src/shared/rules`);
  const ruleClaims = [
    [/(?<![\d.])\b(\d+)\s+rules?\b/gi, rules],
    [/(?<![\d.])\b(\d+),\s*plugin `rules` key/gi, rules],
  ];
  const wrapperClaim = [/(?<![\d.])\b(\d+)\s+(?:generated )?(?:command )?wrappers?\b/gi, wrappers];
  read('README.md').split('\n').forEach((line, i) => {
    if (inWhatsNew('README.md', i + 1) || hasIgnoreReason(line)) return;
    checkStarter('README.md', line, i + 1);
    // Cursor occupies the third column of the host comparison table.
    const cell = line.match(/^\| (?:Rules|Commands) \|[^|]*\|([^|]*)\|/i)?.[1];
    const cursor = cell ?? (/\bCursor\b|plugin's `rules` key/i.test(line) ? line : '');
    const exported = cell !== undefined || /\b(?:orchestkit|ork|exports?|ships?)\b|\.mdc\b|plugin's `rules` key/i.test(cursor);
    const claims = exported ? [...ruleClaims, wrapperClaim] : [wrapperClaim];
    for (const [pattern, expected] of claims) {
      for (const m of cursor.matchAll(pattern)) {
        if (Number(m[1]) !== expected) fail(`README.md:${i + 1}: "${m[0]}" should use ${expected}`);
      }
    }
    if (/^npx skills add yonatangross\/orchestkit\b/.test(line)) {
      const names = [...line.matchAll(/\s-s\s+([\w-]+)/g)].map((m) => m[1]);
      if (names.length !== starter.size || new Set(names).size !== starter.size || names.some((name) => !starter.has(name))) {
        fail(`README.md:${i + 1}: starter command must match the ${starter.size} skills in SKILLS_SH_STARTER`);
      }
    }
    for (const m of line.matchAll(/<!--ork:([\w.-]+)-->(\d+)<!--\/ork-->/g)) {
      const key = LEGACY[m[1]] ?? m[1];
      if (!(key in flat)) fail(`README.md:${i + 1}: marker "${m[1]}" names no fact`);
      else if (Number(m[2]) !== flat[key]) fail(`README.md:${i + 1}: marker "${m[1]}" says ${m[2]}, the tree says ${flat[key]}. Run npm run build`);
    }
  });
}

// ── 5. Surviving prose patterns ───────────────────────────────────────────────
// The floor: versions are legitimately historical everywhere ("added in 2.1.200"), so only the
// floor-claim shapes are read, never every version.
const FLOOR_PATTERNS = [/(?:>=|≥)\s*(2\.\d+\.\d+)/g, /Claude Code (2\.\d+\.\d+) or later/g, /below (2\.\d+\.\d+)/g];
// "N skills, M agents[, and K hooks]" is always a totals claim.
const TRIPLE = /(\d+)\s+skills?,\s*(\d+)\s+agents?(?:,\s*(?:and\s+)?(\d+)\s+hooks?)?/g;
for (const rel of [...handWritten, 'README.md']) {
  if (!existsSync(path.join(ROOT, rel))) continue;
  read(rel).split('\n').forEach((line, i) => {
    if (hasIgnoreReason(line) || inWhatsNew(rel, i + 1)) return;
    for (const pat of FLOOR_PATTERNS) {
      for (const m of line.matchAll(pat)) {
        if (m[1] !== facts.cc.floor) fail(`${rel}:${i + 1}: states CC version ${m[1]}; the supported floor is ${facts.cc.floor} (<MinCC />)`);
      }
    }
    if (rel === 'README.md') return;
    for (const m of line.matchAll(TRIPLE)) {
      const [s, a, h] = [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])];
      if (s !== facts.skills.total || a !== facts.agents.total || (h !== null && h !== facts.hooks.total)) {
        fail(`${rel}:${i + 1}: states "${m[0]}"; the tree has ${facts.skills.total} skills, ${facts.agents.total} agents, ${facts.hooks.total} hooks`);
      }
    }
  });
}

// ── 5b. Plugin manifest description ──────────────────────────────────────────
// The directory listing shows this line. Its counts must be the tree's, and it must carry
// them (an edit that drops the counts would otherwise pass every check above). It names
// skills and agents; the hook count lives in the marketplace description (section 6).
{
  const MANIFEST = 'manifests/ork.json';
  const desc = JSON.parse(read(MANIFEST)).description ?? '';
  const counts = [...desc.matchAll(/(\d+)\s+skills?(?:,|\s+and)\s+(\d+)\s+agents?(?:,?\s+(?:and\s+)?(\d+)\s+hooks?)?/g)];
  if (counts.length === 0) fail(`${MANIFEST} description states no "N skills and M agents" count`);
  for (const m of counts) {
    const [s, a, h] = [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])];
    if (s !== facts.skills.total || a !== facts.agents.total || (h !== null && h !== facts.hooks.total)) {
      fail(`${MANIFEST} description states "${m[0]}"; the tree has ${facts.skills.total} skills, ${facts.agents.total} agents, ${facts.hooks.total} hooks`);
    }
  }
}

// ── 6. Marketplace description ────────────────────────────────────────────────
const MARKETPLACE = '.claude-plugin/marketplace.json';
if (existsSync(path.join(ROOT, MARKETPLACE))) {
  const desc = JSON.parse(read(MARKETPLACE)).description ?? '';
  const hooks = desc.match(/(\d+)\s+hooks?/);
  if (!hooks) fail(`${MARKETPLACE} description states no hook count`);
  else if (Number(hooks[1]) !== facts.hooks.total) fail(`${MARKETPLACE} description states "${hooks[0]}"; the tree has ${facts.hooks.total} hooks`);
  const cmd = desc.match(/\d+\s+commands?/);
  if (cmd) fail(`${MARKETPLACE} description states "${cmd[0]}"; the plugin ships no commands`);
}

// ── 7. Agent memory matrix (#3132) ────────────────────────────────────────────
// A hand-written table, checked against the `memory:` value in every src/agents file so it
// cannot drift: one row per agent with the scope that file carries, no row for an agent that
// does not exist, and the "N project, N local, N none" tally line must match the real split.
const MEMORY_PAGE = `${DOCS_REL}/agents/memory-scopes.mdx`;
if (existsSync(path.join(ROOT, MEMORY_PAGE))) {
  const memoryScopes = new Map(); // agent name -> its `memory:` value ('unset' when absent)
  for (const f of readdirSync(path.join(ROOT, 'src/agents')).filter((n) => n.endsWith('.md') && n !== 'README.md')) {
    const fm = read(`src/agents/${f}`).split(/\n---/)[0];
    memoryScopes.set(f.replace(/\.md$/, ''), fm.match(/^memory:\s*(\S+)/m)?.[1] ?? 'unset');
  }
  const text = read(MEMORY_PAGE);
  const rows = new Map();
  for (const m of text.matchAll(/^\|\s*`([a-z0-9-]+)`\s*\|\s*`?([a-z]+)`?\s*\|/gm)) rows.set(m[1], m[2]);
  for (const [name, scope] of memoryScopes) {
    if (!rows.has(name)) fail(`${MEMORY_PAGE} has no row for agent ${name} (memory: ${scope})`);
    else if (rows.get(name) !== scope) fail(`${MEMORY_PAGE} lists ${name} as ${rows.get(name)}; src/agents/${name}.md says memory: ${scope}`);
  }
  for (const name of rows.keys()) {
    if (!memoryScopes.has(name)) fail(`${MEMORY_PAGE} has a row for ${name}, which is not an agent in src/agents`);
  }
  const tally = ['project', 'user', 'local', 'none', 'unset']
    .map((s) => [s, [...memoryScopes.values()].filter((v) => v === s).length])
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${s}`)
    .join(', ');
  if (!text.includes(tally)) fail(`${MEMORY_PAGE} does not state the real scope split "${tally}"`);
}

// ── 8. Stale catalog totals on every live surface (#5827) ─────────────────────
const expected = expectedFrom(flat, starterSizeOf(ROOT));
const scan = scanTree(ROOT);
const liveList = scan.files;
if (liveList.length === 0) fail('no live files found to scan; refusing to report a clean scan of nothing');
for (const { rel, size } of scan.oversized) {
  fail(`${rel}: ${size} bytes, above the ${MAX_BYTES}-byte read limit of the stale-total scan. Split it, or add it to EXCLUDED in scripts/lib/count-literals.mjs with a reason`);
}
for (const rel of liveList) {
  for (const c of staleClaimsInText(scan.texts.get(rel), expected, rel)) {
    if (inWhatsNew(rel, c.line)) continue;
    if (c.kind === 'marker') {
      fail(`${rel}:${c.line}:${c.col}: "${c.snippet}" is a docs-facts-ignore marker without a reason; write \`docs-facts-ignore: <two or more words on why>\``);
      continue;
    }
    const want =
      c.kind === 'starter'
        ? `the skills.sh starter ships ${c.want} skills (the -s flags of SKILLS_SH_STARTER in docs/site/lib/host-installs.ts)`
        : c.subset
          ? `the text names the subset ${c.subset}, which is ${c.want}${c.total != null ? ` (the total is ${c.total})` : ''}`
          : `the tree has ${c.want} ${c.kind}s in total, and the text names no subset (a qualifier from QUALIFIERS in scripts/lib/count-literals.mjs)`;
    fail(`${rel}:${c.line}:${c.col}: states "${c.snippet}", but ${want}. Render the fact (<Count k="..." />, a README marker) or reword; a dated sample or a third-party figure carries "docs-facts-ignore: <reason>"`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(e);
  console.error(`check-docs-facts: ${errors.length} problem(s).`);
  process.exit(1);
}
const left = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(
  `check-docs-facts: OK (${scanned} governed files with 0 hand-typed counts; ${left} counts left on ${Object.keys(counts).length} unwired pages, held by ${BASELINE_REL}; floor ${facts.cc.floor}; ${liveList.length} live files scanned for stale totals, ${scan.binary} binary by content)`,
);
