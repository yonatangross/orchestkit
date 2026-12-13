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
 *     it goes below (run with --update-baseline). A governed page may not appear in it.
 *  4. README.md stamped markers hold the fact value.
 *  5. Two prose patterns survive, on every hand-written page, because no lexical ban can
 *     cover them: the Claude Code floor (a version appears legitimately in history, so only
 *     the floor-claim shapes are checked) and the "N skills, M agents, K hooks" triple.
 *  6. The marketplace description names no commands (the plugin ships none).
 *
 *  Exempt from 2 and 5: the README.md What's New block, a whole-line <!--ork:whats-new--> to
 *  the next whole-line <!--/ork--> (strict rules at withoutWhatsNew; ambiguous input is
 *  scanned). scripts/stamp-whats-new.mjs writes it from CHANGELOG.md, so its counts are
 *  release history ("cut the catalog to 35 skills"), not live claims, and hand edits there
 *  are overwritten by the build anyway.
 *
 *  7. The agent memory matrix page (agents/memory-scopes.mdx, #3132) row by row against each
 *     agent's `memory:` value, and its tally line against the real split.
 *
 * Usage: node scripts/check-docs-facts.mjs [--root <dir>] [--update-baseline]
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { literalsInText } from './lib/count-literals.mjs';

const require = createRequire(import.meta.url);
const { computeFacts, flatFacts } = require('./lib/site-facts.js');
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

// The generated What's New block in README.md quotes CHANGELOG.md, so its counts are history.
// Its lines are blanked (newlines kept, so reported line numbers stay right) before the count
// and prose scans. The exemption is narrow on purpose, because a loose one hides live counts:
//  - README.md only; every other file is scanned whole.
//  - The opener appears exactly once in the file, as a whole line, outside a code fence.
//  - The block closes at the next whole-line <!--/ork--> (how scripts/stamp-whats-new.mjs
//    writes it), and nothing between the two lines is a fence, another ork marker of any kind,
//    or a closer.
// Anything else (no closer, a nested or repeated opener, a fenced or inline marker, a stamped
// count inside) is ambiguous, and the whole file is scanned.
const WHATS_NEW_FILE = 'README.md';
const WHATS_NEW_START = '<!--ork:whats-new-->';
const WHATS_NEW_END = '<!--/ork-->';
// A CommonMark fence: up to three spaces, then three or more backticks or tildes. It closes
// only on the same character, at least as long, with nothing after it, so a backtick line
// shown inside a tilde fence (or a shorter run) does not end the example.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
function withoutWhatsNew(text) {
  if (text.split(WHATS_NEW_START).length !== 2) return text;
  const lines = text.split('\n');
  let open = null; // the run that opened the current fence, e.g. '~~~~'
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].match(FENCE);
    if (open) {
      if (f && f[1][0] === open[0] && f[1].length >= open.length && !f[2].trim()) open = null;
    } else if (f) {
      open = f[1];
    } else if (lines[i].trim() === WHATS_NEW_START) {
      start = i;
      break;
    }
  }
  if (start === -1) return text;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === WHATS_NEW_END) {
      for (let j = start; j <= i; j++) lines[j] = '';
      return lines.join('\n');
    }
    if (/^\s*(```|~~~)/.test(line) || line.includes('<!--ork:') || line.includes(WHATS_NEW_END)) return text;
  }
  return text;
}
const readScanned = (rel) => (rel === WHATS_NEW_FILE ? withoutWhatsNew(read(rel)) : read(rel));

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
  for (const l of literalsInText(readScanned(rel))) {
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
for (const rel of handWritten) {
  if (GOVERNED.includes(rel)) continue;
  const n = literalsInText(read(rel)).length;
  if (n) counts[rel] = n;
}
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

// ── 4. README stamped markers ─────────────────────────────────────────────────
// Short marker names used before the facts module existed.
const LEGACY = { 'hooks-global': 'hooks.global', 'hooks-agent': 'hooks.agent', 'hooks-skill': 'hooks.skill', invocable: 'skills.invocable', events: 'hooks.events' };
if (existsSync(path.join(ROOT, 'README.md'))) {
  read('README.md').split('\n').forEach((line, i) => {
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
  readScanned(rel).split('\n').forEach((line, i) => {
    if (/docs-facts-ignore:\s*\S/.test(line)) return;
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

// ── 6. Marketplace description ────────────────────────────────────────────────
const MARKETPLACE = '.claude-plugin/marketplace.json';
if (existsSync(path.join(ROOT, MARKETPLACE))) {
  const desc = JSON.parse(read(MARKETPLACE)).description ?? '';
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

if (errors.length) {
  for (const e of errors) console.error(e);
  console.error(`check-docs-facts: ${errors.length} problem(s).`);
  process.exit(1);
}
const left = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(
  `check-docs-facts: OK (${scanned} governed files with 0 hand-typed counts; ${left} counts left on ${Object.keys(counts).length} unwired pages, held by ${BASELINE_REL}; floor ${facts.cc.floor})`,
);
