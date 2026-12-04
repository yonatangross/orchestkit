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
 * Scope: docs/site/content/docs/**\/*.mdx excluding generated paths, plus README.md.
 * The context7 agent-count check also runs on src/skills/*\/references/*.md (the
 * canonical source of the excluded generated skill pages).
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
for (const f of agentFiles) {
  const fm = readFileSync(path.join(ROOT, 'src/agents', f), 'utf8').split(/\n---/)[0];
  const model = fm.match(/^model:\s*(\S+)/m)?.[1];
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
// Both shapes count only on a line that names context7, so "2 agents grant only
// Tavily tools" stays a true sentence about something else.
// Group 2 is the text after "of"; its TRAILING number is the denominator, so
// "36", "the 36" and "OrchestKit's 36" are all checked, while a
// <Count k="agents" /> component has no trailing number and passes.
const CONTEXT7_CLAIM = /(\d+)(?: of ([^.\n]{0,30}?))? agents? (?:that )?grant\b/g;
// "that is **31 of 36 agents** whose behaviour changes when context7 is absent",
// and the bare table-cell form "22 of 36 agents" on a context7 line, any verb.
// The `[^.\n|\d]` gap keeps it inside one clause and one table cell.
const CONTEXT7_OF_CLAIM = /(\d+) of (?:[^.\n|\d]{0,30}?)(\d+) agents?\b/g;
const TRAILING_NUMBER = /(\d+)\s*$/;
const NAMES_CONTEXT7 = /context7/i;

function* mdxFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (EXCLUDE.includes(p)) continue;
    if (e.isDirectory()) yield* mdxFiles(p);
    else if (e.name.endsWith('.mdx')) yield p;
  }
}

// Skill reference files are the canonical source of the generated
// docs/reference/skills pages (which stay excluded above). The original
// "22 of 36 agents" bug lived in mcp-version-matrix.md, so the context7 count
// check runs on them too. Like README, they get that check only.
function* skillReferences() {
  const skillsDir = path.join(ROOT, 'src/skills');
  for (const d of readdirSync(skillsDir, { withFileTypes: true })) {
    const refs = path.join(skillsDir, d.name, 'references');
    if (!d.isDirectory() || !existsSync(refs)) continue;
    for (const f of readdirSync(refs, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith('.md')) yield path.join(refs, f.name);
    }
  }
}

let errors = 0;
const README = path.join(ROOT, 'README.md');
const contextOnly = new Set([...(existsSync(README) ? [README] : []), ...skillReferences()]);
const files = [...mdxFiles(DOCS), ...contextOnly];
for (const file of files) {
  const rel = path.relative(ROOT, file);
  const isReadme = contextOnly.has(file); // context7 check only
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.includes('docs-facts-ignore')) return;
    if (NAMES_CONTEXT7.test(line)) {
      const seen = new Set();
      for (const pat of [CONTEXT7_CLAIM, CONTEXT7_OF_CLAIM]) {
        for (const m of line.matchAll(pat)) {
          if (seen.has(m.index)) continue; // same text already reported by the "grant" shape
          seen.add(m.index);
          if (Number(m[1]) !== context7Agents) {
            console.error(`${rel}:${i + 1} states "${m[0]}" — actual: ${context7Agents} agents grant mcp__context7__*`);
            errors++;
          }
          const denom = pat === CONTEXT7_OF_CLAIM ? m[2] : TRAILING_NUMBER.exec(m[2] ?? '')?.[1];
          if (denom !== undefined && Number(denom) !== agents) {
            console.error(`${rel}:${i + 1} states "${m[0]}" — actual: ${agents} agents in total`);
            errors++;
          }
        }
      }
    }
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
