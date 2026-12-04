#!/usr/bin/env node
/**
 * check-docs-facts.mjs — fail CI when hand-written docs pages state a Claude Code
 * floor or a component-count triple that contradicts the repo's ground truth.
 *
 * Why: the build-drift gate only covers GENERATED paths (content/docs/reference,
 * content/docs/skills/by-category). Hand-written pages hard-coding facts rot
 * silently across releases (observed: floor 2.1.148 advertised 10 days after the
 * 2.1.183 bump). Pages should prefer <Count k="..."/> / <MinCC /> from
 * @/components/count; this gate catches the literals that remain (frontmatter,
 * code blocks, future additions).
 *
 * Also checks two agent facts derived from src/agents frontmatter at run time:
 * the model split ("6 agents use `opus`") and the number of agents granting
 * mcp__context7__* (also in README.md). Both were wrong in hand-written pages.
 *
 * Also checks the agent memory matrix page (agents/memory-scopes.mdx, #3132) row by
 * row against each agent's `memory:` value.
 *
 * Scope: docs/site/content/docs/**\/*.mdx excluding generated paths, plus README.md.
 * The context7 grant count is checked in more places: it is authored in
 * src/skills/**\/*.md and src/agents/*.md (the mcp-version-matrix row lives there)
 * and copied into the generated reference pages, so all of those are read for it.
 * A fraction counts as the context7 claim only inside the sentence (or, for the
 * verb-less "N of M agents", the clause) that names context7; a table row counts
 * only when its first cell names context7.
 * Escape hatch: lines containing "docs-facts-ignore" are skipped.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs/site/content/docs');
const EXCLUDE = [
  path.join(DOCS, 'reference'),
  path.join(DOCS, 'skills/by-category'),
];

// ── Ground truth ────────────────────────────────────────────────────────────
const floor = JSON.parse(
  readFileSync(path.join(ROOT, 'shared/cc-support.json'), 'utf8'),
).supported_floor;

// Skills = dirs containing a SKILL.md (src/shared/ is not a skill)
const skills = readdirSync(path.join(ROOT, 'src/skills'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .filter((d) => existsSync(path.join(ROOT, 'src/skills', d.name, 'SKILL.md')))
  .length;

// Agents = definition files only (README.md is not an agent)
const agentFiles = readdirSync(path.join(ROOT, 'src/agents'))
  .filter((f) => f.endsWith('.md') && f !== 'README.md');
const agents = agentFiles.length;

// Model split and context7 grants come from each agent's frontmatter, never typed.
const modelSplit = { opus: 0, sonnet: 0, haiku: 0, inherit: 0 };
let context7Agents = 0;
const memoryScopes = new Map(); // agent name -> its `memory:` value ('unset' when absent)
for (const f of agentFiles) {
  const fm = readFileSync(path.join(ROOT, 'src/agents', f), 'utf8').split(/\n---/)[0];
  const model = fm.match(/^model:\s*(\S+)/m)?.[1];
  memoryScopes.set(f.replace(/\.md$/, ''), fm.match(/^memory:\s*(\S+)/m)?.[1] ?? 'unset');
  if (model && model in modelSplit) modelSplit[model]++;
  if (/mcp__context7__/.test(fm)) context7Agents++;
}

const hooksDesc = JSON.parse(
  readFileSync(path.join(ROOT, 'src/hooks/hooks.json'), 'utf8'),
).description;
const hooksMatch = hooksDesc.match(/=\s*(\d+)\s+total hooks/);
if (!hooksMatch) {
  console.error('check-docs-facts: cannot parse hook total from hooks.json description');
  process.exit(1);
}
const hooks = Number(hooksMatch[1]);

// ── Checks ──────────────────────────────────────────────────────────────────
// Floor-claim shapes; every captured 2.x.x version must equal the floor.
const FLOOR_PATTERNS = [
  /(?:>=|≥)\s*(2\.\d+\.\d+)/g,
  /Claude Code (2\.\d+\.\d+) or later/g,
  /below (2\.\d+\.\d+)/g,
];
// "N skills, M agents[, and K hooks]" is always a totals claim.
const TRIPLE = /(\d+)\s+skills?,\s*(\d+)\s+agents?(?:,\s*(?:and\s+)?(\d+)\s+hooks?)?/g;

// "6 agents use `opus`", "**23 agents** use `sonnet`", "4 agents inherit".
const MODEL_CLAIM = /(\d+) agents?\*{0,2} (?:uses? [`*]*(opus|sonnet|haiku|inherit)\b|(inherit)\b)/gi;
// "22 of the 36 agents grant `mcp__context7__*`", "the 22 agents that grant it".
// Group 2 is the text after "of"; its TRAILING number is the denominator, so
// "36", "the 36" and "OrchestKit's 36" are all checked, while a
// <Count k="agents" /> component has no trailing number and passes.
const CONTEXT7_GRANT = /(?<![\d/])(\d+)(?: (?:out )?of ([^.\n]{0,30}?))? agents? (?:that )?grant\b/g;
// "that is **31 of 36 agents** whose behaviour changes when context7 is absent",
// "31/36 agents", "31 out of 36 agents", and the bare table-cell form
// "22 of 36 agents", any verb. The `[^.\n|\d]` gap keeps it inside one clause
// and one table cell.
const CONTEXT7_FRACTION = /(\d+)(?:\s*\/\s*| (?:out )?of )(?:[^.\n|\d]{0,30}?)(\d+) agents?\b/g;
const TRAILING_NUMBER = /(\d+)\s*$/;
const NAMES_CONTEXT7 = /context7/i;
const IGNORE = 'docs-facts-ignore';

// Scope of a context7 claim. A "N of M agents" fraction is the context7 grant
// count only when context7 is named by the same sentence (or, for the verb-less
// fraction, the same clause), so "31 of 36 agents grant context7. Separately,
// 2 of 36 agents run this audit." stays a true line. Hard breaks end a sentence;
// soft breaks split one sentence into clauses. Abbreviations ("e.g.", "vs.")
// are not sentence ends. Markdown is read per paragraph, not per line, so a
// claim wrapped across lines is still one sentence.
const HARD_BREAK = /(?<!\b(?:e\.g|i\.e|vs))[.!?]\s+|;\s+|\s\|\s/g;
const SOFT_BREAK = /,\s+(?:and|but|while|whereas)\s+|\s+(?:but|while|whereas)\s+/gi;
const BLOCK_START = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|```|---)/;

function* spans(text, re) {
  let start = 0;
  for (const m of text.matchAll(re)) {
    yield [start, m.index];
    start = m.index + m[0].length;
  }
  yield [start, text.length];
}

// Paragraph blocks with a char -> line map. A table row is its own block, and is
// "keyed" to context7 only when its FIRST cell names it. A line marked
// docs-facts-ignore is blanked and ends its paragraph.
function toBlocks(lines) {
  const out = [];
  let cur = null;
  const flush = () => { if (cur) out.push(cur); cur = null; };
  lines.forEach((raw, i) => {
    if (raw.includes(IGNORE) || !raw.trim()) return flush();
    const isTable = /^\s*\|/.test(raw);
    if (isTable || BLOCK_START.test(raw)) flush();
    if (isTable) {
      out.push({ text: raw, owner: new Array(raw.length).fill(i + 1), keyed: NAMES_CONTEXT7.test(raw.trim().split('|')[1] ?? '') });
      return;
    }
    if (!cur) cur = { text: '', owner: [], keyed: false };
    if (cur.text) { cur.text += ' '; cur.owner.push(i + 1); }
    cur.text += raw;
    for (let k = 0; k < raw.length; k++) cur.owner.push(i + 1);
  });
  flush();
  return out;
}

let errors = 0;

function checkContext7(file) {
  const content = readFileSync(file, 'utf8');
  if (!NAMES_CONTEXT7.test(content)) return;
  const rel = path.relative(ROOT, file);
  for (const block of toBlocks(content.split('\n'))) {
    // A keyed table row is one scope: every claim in it is about context7.
    const sentences = block.keyed ? [[0, block.text.length]] : [...spans(block.text, HARD_BREAK)];
    for (const [s, e] of sentences) {
      const sentence = block.text.slice(s, e);
      if (!block.keyed && !NAMES_CONTEXT7.test(sentence)) continue;
      const clauses = block.keyed ? null : [...spans(sentence, SOFT_BREAK)];
      const seen = new Set();
      for (const [pat, isFraction] of [[CONTEXT7_GRANT, false], [CONTEXT7_FRACTION, true]]) {
        for (const m of sentence.matchAll(pat)) {
          if (seen.has(m.index)) continue; // same text already reported by the "grant" shape
          seen.add(m.index);
          if (isFraction && clauses) {
            const [a, z] = clauses.find(([from, to]) => m.index >= from && m.index < to);
            if (!NAMES_CONTEXT7.test(sentence.slice(a, z))) continue; // a different subject
          }
          const where = `${rel}:${block.owner[s + m.index]}`;
          if (Number(m[1]) !== context7Agents) {
            console.error(`${where} states "${m[0]}" — actual: ${context7Agents} agents grant mcp__context7__*`);
            errors++;
          }
          const denom = isFraction ? m[2] : TRAILING_NUMBER.exec(m[2] ?? '')?.[1];
          if (denom !== undefined && Number(denom) !== agents) {
            console.error(`${where} states "${m[0]}" — actual: ${agents} agents in total`);
            errors++;
          }
        }
      }
    }
  }
}

function* walk(dir, wanted, exclude = []) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (exclude.includes(p) || e.name === 'node_modules') continue;
    if (e.isDirectory()) yield* walk(p, wanted, exclude);
    else if (wanted.test(e.name)) yield p;
  }
}

const README = path.join(ROOT, 'README.md');
const readme = existsSync(README) ? [README] : [];
// Hand-written pages get every check below.
const files = [...walk(DOCS, /\.mdx$/, EXCLUDE), ...readme];
// The context7 grant count is also read where it is authored (src/skills, src/agents)
// and in the generated pages derived from it (the build-drift jobs keep those in
// sync, so a stale copy cannot hide there).
const context7Files = new Set([
  ...files,
  ...walk(DOCS, /\.mdx$/),
  ...walk(path.join(ROOT, 'src/skills'), /\.mdx?$/),
  ...walk(path.join(ROOT, 'src/agents'), /\.md$/),
]);
for (const file of context7Files) checkContext7(file);

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const isReadme = file === README;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.includes(IGNORE)) return;
    if (isReadme) return; // the remaining checks stay scoped to the docs pages
    MODEL_CLAIM.lastIndex = 0;
    for (const m of line.matchAll(MODEL_CLAIM)) {
      const model = (m[2] ?? m[3]).toLowerCase();
      if (Number(m[1]) !== modelSplit[model]) {
        console.error(`${rel}:${i + 1} states "${m[0]}" — actual: ${modelSplit[model]} agents use ${model} (split ${JSON.stringify(modelSplit)})`);
        errors++;
      }
    }
    for (const pat of FLOOR_PATTERNS) {
      pat.lastIndex = 0;
      for (const m of line.matchAll(pat)) {
        if (m[1] !== floor) {
          console.error(`${rel}:${i + 1} states CC version ${m[1]} — supported floor is ${floor}`);
          errors++;
        }
      }
    }
    TRIPLE.lastIndex = 0;
    for (const m of line.matchAll(TRIPLE)) {
      const [s, a] = [Number(m[1]), Number(m[2])];
      const h = m[3] === undefined ? null : Number(m[3]);
      if (s !== skills || a !== agents || (h !== null && h !== hooks)) {
        console.error(`${rel}:${i + 1} states "${m[0]}" — actual: ${skills} skills, ${agents} agents, ${hooks} hooks`);
        errors++;
      }
    }
  });
}

// The agent memory matrix (#3132) is a hand-written table; it is checked against the
// `memory:` value in every src/agents file so it cannot drift: one row per agent with
// the scope that file carries, no row for an agent that does not exist, and the
// "N project, N local, N none" tally line must match the real split.
const MEMORY_PAGE = path.join(DOCS, 'agents/memory-scopes.mdx');
if (existsSync(MEMORY_PAGE)) {
  const rel = path.relative(ROOT, MEMORY_PAGE);
  const text = readFileSync(MEMORY_PAGE, 'utf8');
  const rows = new Map();
  for (const m of text.matchAll(/^\|\s*`([a-z0-9-]+)`\s*\|\s*`?([a-z]+)`?\s*\|/gm)) rows.set(m[1], m[2]);
  for (const [name, scope] of memoryScopes) {
    if (!rows.has(name)) {
      console.error(`${rel} has no row for agent ${name} (memory: ${scope})`);
      errors++;
    } else if (rows.get(name) !== scope) {
      console.error(`${rel} lists ${name} as ${rows.get(name)} — src/agents/${name}.md says memory: ${scope}`);
      errors++;
    }
  }
  for (const name of rows.keys()) {
    if (!memoryScopes.has(name)) {
      console.error(`${rel} has a row for ${name}, which is not an agent in src/agents`);
      errors++;
    }
  }
  const tally = ['project', 'user', 'local', 'none', 'unset']
    .map((s) => [s, [...memoryScopes.values()].filter((v) => v === s).length])
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${s}`)
    .join(', ');
  if (!text.includes(tally)) {
    console.error(`${rel} does not state the real scope split "${tally}"`);
    errors++;
  }
}

// The marketplace description is hand-kept (no generator writes it). It claimed
// "47 commands" long after the plugin stopped shipping a commands directory.
const MARKETPLACE = path.join(ROOT, '.claude-plugin/marketplace.json');
if (existsSync(MARKETPLACE)) {
  const desc = JSON.parse(readFileSync(MARKETPLACE, 'utf8')).description ?? '';
  const cmd = desc.match(/\d+\s+commands?/);
  if (cmd) {
    console.error(`.claude-plugin/marketplace.json description states "${cmd[0]}" — the plugin ships no commands`);
    errors++;
  }
}

if (errors) {
  console.error(`check-docs-facts: ${errors} stale fact(s). Fix the value, use <Count k="..."/> / <MinCC />, or mark the line with docs-facts-ignore.`);
  process.exit(1);
}
console.log(`check-docs-facts: OK (floor ${floor}, ${skills} skills, ${agents} agents, ${hooks} hooks)`);
