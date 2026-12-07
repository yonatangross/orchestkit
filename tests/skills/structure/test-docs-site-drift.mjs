#!/usr/bin/env node
// ============================================================================
// Docs-Site Drift  (the docs/site/content counterpart of validate-counts.sh)
// ============================================================================
// WHAT IT GUARDS
//   Two ways docs/site/content/docs/**/*.mdx silently stops matching reality:
//
//     1. DEAD COMMAND — a page tells the reader to run `/ork:<name>` for a
//        skill that does not exist in src/skills/. The reader types it and
//        gets "skill not found". Nothing catches this today.
//
//     2. STALE TOTAL — a page states a plugin-wide count ("OrchestKit has
//        112 skills", "all 37 agents") that no longer matches src/.
//
// THE GAP THIS FILLS
//   `bin/validate-counts.sh` already gates the repo's OWN count surfaces
//   (.claude-plugin/plugin.json, CLAUDE.md, manifests, marketplace). It does
//   NOT look at docs/site/content/**, which is why the 2026-08-01 audit found
//   12 wrong totals and 5 dead commands there while validate-counts.sh was
//   passing green. This test extends the same discipline to the docs site.
//
// GROUND TRUTH IS DERIVED, NEVER HARDCODED
//   Counts come from counting src/ at runtime, so this test cannot itself go
//   stale when a skill or agent is added. `src/agents/README.md` is excluded —
//   it is documentation, not an agent (that off-by-one is what made the
//   original audit misreport 36 as 37).
//
// WHAT IT DELIBERATELY DOES NOT FLAG
//   - Subset counts. "12 hooks with `type: http`", "40 skills set `effort:`",
//     "spawns up to 14 agents" are all correct statements about a subset.
//     Only lines matching an explicit TOTAL_CLAIM pattern are checked.
//   - Teaching placeholders: /ork:foo, /ork:my-skill, /ork:skill-name, ...
//   - Deliberate references to things that do not exist — negative examples
//     ("don't pretend a /ork:experiment skill exists"), removal notes
//     ("ork:agents-view was removed in favor of ..."), and roadmap items
//     tracked by issue number. Those live in KNOWN_ABSENT below WITH a reason,
//     so adding one is a conscious act, not an accident.
// ============================================================================

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative } from 'node:path';

const ROOT = new URL('../../../', import.meta.url).pathname;
const CONTENT = join(ROOT, 'docs/site/content/docs');

// --- ground truth, derived ---------------------------------------------------
const skills = new Set(
  readdirSync(join(ROOT, 'src/skills'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'src/skills', d.name, 'SKILL.md')))
    .map((d) => d.name),
);
const agents = new Set(
  readdirSync(join(ROOT, 'src/agents'))
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .map((f) => f.slice(0, -3)),
);
// Hook total comes from bin/count-hooks.sh, the same script validate-counts.sh
// trusts. An earlier revision of this gate skipped `hooks` outright on the
// grounds that no single src/ path yields the number — that blind spot let
// "183 hooks" (actual 218) sit uncaught in foundations/skills-agents-hooks.mdx
// while this test reported SUCCESS.
let hookTotal = null;
try {
  const out = execFileSync('bash', [join(ROOT, 'bin/count-hooks.sh')], { encoding: 'utf8' });
  const m = out.match(/TOTAL=(\d+)/);
  if (m) hookTotal = Number(m[1]);
} catch {
  /* leave null — reported below rather than silently skipped */
}

// Plugin-shipped dynamic workflows are a THIRD component type that also answers
// to /ork:<name>, namespaced `${plugin}:${meta.name}` by the CC workflow loader.
// Ground truth is the manifest's workflows[] plus each script's own meta.name —
// the filename and the invocable name are allowed to differ, so the name must be
// read from the file, not inferred from the path. Without this set, documenting a
// real, invocable workflow was reported as a DEAD reference (hit for real when
// /ork:skill-fitness was first written down).
const workflows = new Set();
try {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifests/ork.json'), 'utf8'));
  for (const rel of manifest.workflows ?? []) {
    const p = join(ROOT, 'src', rel);
    if (!existsSync(p)) continue;
    const m = readFileSync(p, 'utf8').match(/name:\s*['"]([^'"]+)['"]/);
    if (m) workflows.add(m[1]);
  }
} catch {
  /* leave empty — a missing/!parseable manifest is caught by test:manifests */
}

const TRUTH = { skills: skills.size, agents: agents.size, hooks: hookTotal };

// Skills a reader can actually type as /ork:<name>. A reference to a
// non-invocable skill renders as a command that silently does nothing.
// Held as a RATCHET, not a hard zero: the docs carry a large existing backlog
// of these, and failing on all of them would report a regression that did not
// happen. House pattern, same as UNREACHABLE_BASELINE in test-skill-reachability.
// 66 is the measured backlog as of 2026-08-01, not a target. The big
// contributors are demo-producer (22), analytics (9), configure (9) and
// audit-full (5) — skills the docs present with a slash form they do not have.
// Ratchet DOWN as those pages get reworded; never raise it to make a red run go
// green. `ORK_DOCS_NONINVOCABLE_BASELINE` exists for a deliberate, reviewed bump.
const NON_INVOCABLE_BASELINE = Number(process.env.ORK_DOCS_NONINVOCABLE_BASELINE ?? 64);
const invocable = new Set(
  [...skills].filter((s) =>
    /^user-invocable:\s*true/m.test(readFileSync(join(ROOT, 'src/skills', s, 'SKILL.md'), 'utf8')),
  ),
);

// --- one generated reference page per user-invocable skill (GH-3902) --------
// Every skill gets a page from scripts/_build-docs-generate.py: a flat
// <slug>.mdx, or a split folder whose index.mdx keeps the original URL when
// the assembled page would cross the 25K-token page budget ora.ai scores
// against (~90 KB, SPLIT_OVER_BYTES in the generator). A user-invocable skill
// with no page means a reader who runs /ork:<name> and clicks through finds
// nothing; a page over budget means the page exists but scores over the
// ceiling. Both are hard failures, not a ratchet: the generator already
// splits, so any hit is a generator or wiring regression, not a backlog.
const SKILLS_REF = join(CONTENT, 'reference', 'skills');
const PAGE_BUDGET_BYTES = 90_000; // mirrors SPLIT_OVER_BYTES in scripts/_build-docs-generate.py

function listPageFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...listPageFiles(p));
    else out.push(p);
  }
  return out;
}

const missingPages = [];
const overBudgetPages = [];
for (const s of invocable) {
  const flat = join(SKILLS_REF, `${s}.mdx`);
  if (existsSync(flat)) {
    if (statSync(flat).size > PAGE_BUDGET_BYTES) {
      overBudgetPages.push({ rel: relative(ROOT, flat), bytes: statSync(flat).size });
    }
    continue;
  }
  const folder = join(SKILLS_REF, s);
  if (existsSync(join(folder, 'index.mdx'))) {
    for (const f of listPageFiles(folder)) {
      if (statSync(f).size > PAGE_BUDGET_BYTES) {
        overBudgetPages.push({ rel: relative(ROOT, f), bytes: statSync(f).size });
      }
    }
    continue;
  }
  missingPages.push(s);
}

// --- references that are absent ON PURPOSE ----------------------------------
// Every entry needs a reason. If a skill by this name is ever really added,
// the entry becomes dead weight — remove it then.
const KNOWN_ABSENT = new Map([
  ['experiment', 'negative example — the docs say outright that no such skill exists'],
  ['agents-view', 'removal note — retired in favour of the native `claude agents` CLI'],
  ['design-iterate', 'roadmap item — M124 / issue #1393, documented as not yet built'],
  ['scaffold', 'illustrative failure case — merged into `implement` in v7.2.0'],
  ['build-optimizer', 'demo-config example in demo-producer, not a real command'],
  ['code-walkthrough', 'demo-config example in demo-producer, not a real command'],
  ['comments', 'the `<!-- ork:comments -->` marker that opens a task artifact\'s comment block, an HTML comment, not a command'],
  ['ci-sentinel', 'the `<!-- ork:ci-sentinel sha=... -->` marker the ci-sentinel workflow writes on its PR comments, an HTML comment, not a command; the skill itself was removed in the lean cut'],
]);

const PLACEHOLDER = new Set([
  'foo', 'bar', 'baz', 'x', 'xxx', 'my-skill', 'skill-name', 'skillname', 'skill', 'name',
]);

// --- a line only counts as a TOTAL claim if it says so ----------------------
// `[\s-]*` and the optional plural are both load-bearing. An earlier revision
// required whitespace and a plural noun, so "the full 37-agent registry" and
// "the 37-agent catalog" sailed past in three source files while this gate
// reported SUCCESS. Hyphenated attributive forms are how people write these.
const TOTAL_CLAIM = [
  /OrchestKit(?:'s)?\s+(?:has\s+|includes?\s+)?(\d{2,4})[\s-]*(skills?|agents?|hooks?)/i,
  /OrchestKit:\s*(\d{2,4})[\s-]*(skills?|agents?|hooks?)/i,
  /\b(?:full|complete|entire)\s+(\d{2,4})-(skill|agent|hook)\b/i,
  // "all N agents" ONLY counts as a total when the sentence claims completeness.
  // Bare "All 14 agents" in a table cell is /ork:implement's fanout, and
  // "all 33 skills using AskUserQuestion" is a qualified subset — neither is a
  // plugin-wide claim, and flagging them would make this gate cry wolf.
  // `full(?!-)` so "Full-stack" in a table cell does not read as "full reference".
  /\b(?:full(?!-)|complete(?!-)|entire|every)\b[^.]{0,40}?\ball\s+(\d{2,4})\s*(skills|agents|hooks)\b/i,
  /\bork:\s*(\d{2,4})\s*(skills|agents|hooks)/i,
  // "**N hooks** across 12 categories" is a plugin-wide total, not a subset:
  // the categories it spans are the whole taxonomy. It named no plugin, so none
  // of the patterns above reached it, and it sat stale in the SAME file this
  // gate's own header cites for the "183 hooks (actual 218)" miss (#3354).
  /\*\*(\d{2,4})\s*(skills|agents|hooks)\*\*\s+across\s+\d+\s+categor/i,
];

// --- the command / reference split -----------------------------------------
// TOTAL_CLAIM only knew skills, agents and hooks, so the split of the skill
// total went unchecked: on 2026-09-25 /docs/reference said "35 commands + 70
// auto-injected references" (sum 105, actual 36 + 72) and the command-skills
// title said 18 while its body said 35. Each shape below is a claim about the
// WHOLE split, never a subset ("48 reference skills are hidden" stays legal).
const TRUTH_SPLIT = { commands: invocable.size, references: skills.size - invocable.size };
const SPLIT_CLAIM = [
  [/\b(\d{1,3})\s+Commands You Can Invoke\b/, 'commands'],
  [/\b(\d{1,3})\s+commands?\s*(?:\+|and|plus)\s*\d{1,3}\s+(?:auto-injected\s+)?references?\b/i, 'commands'],
  [/\b\d{1,3}\s+commands?\s*(?:\+|and|plus)\s*(\d{1,3})\s+(?:auto-injected\s+)?references?\b/i, 'references'],
  [/\b(?:all|every)\s+(\d{1,3})\s+(?:user-invocable\s+)?command skills\b/i, 'commands'],
  [/\bthe\s+(?:\*\*)?(\d{1,3})\s+skills(?:\*\*)?\s+with\s+`user-invocable: true`/i, 'commands'],
  [/\bthe\s+(?:\*\*)?(\d{1,3})\s+skills(?:\*\*)?\s+with\s+`user-invocable: false`/i, 'references'],
  [/\bThe\s+(\d{1,3})\s+user-invocable:false skills\b/, 'references'],
  [/\[(\d{1,3})\s+Reference Skills\]/, 'references'],
  [/\[(\d{1,3})\s+Commands?\b[^\]]*\]/, 'commands'],
];

const REF = /\/?\bork:([a-z0-9][a-z0-9-]*)/g;

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (e.endsWith('.mdx')) out.push(p);
  }
  return out;
}

const files = walk(CONTENT);
const deadRefs = [];
const staleCounts = [];
const nonInvocable = [];

for (const path of files) {
  const rel = relative(ROOT, path);
  const text = readFileSync(path, 'utf8');
  const lines = text.split('\n');

  lines.forEach((line, idx) => {
    REF.lastIndex = 0;
    let m;
    while ((m = REF.exec(line)) !== null) {
      const name = m[1];
      if (PLACEHOLDER.has(name) || KNOWN_ABSENT.has(name)) continue;
      // Workflows are always invocable by name once the loader registers them,
      // so they short-circuit before the skill invocability check below.
      if (workflows.has(name)) continue;
      if (skills.has(name) || agents.has(name)) {
        // Exists, but can the reader actually invoke it? Only count the
        // slash-command form; `ork:foo` in a prose list is a cross-reference,
        // not an instruction to type something.
        if (skills.has(name) && !invocable.has(name) && line.includes(`/ork:${name}`)) {
          nonInvocable.push({ rel, line: idx + 1, name });
        }
        continue;
      }
      deadRefs.push({ rel, line: idx + 1, name, text: line.trim().slice(0, 110) });
    }

    for (const re of TOTAL_CLAIM) {
      const c = line.match(re);
      if (!c) continue;
      const n = Number(c[1]);
      // normalise singular attributive forms ("37-agent") to the plural key
      const noun = c[2].toLowerCase().replace(/^(skill|agent|hook)$/, '$1s');
      if (TRUTH[noun] == null) continue; // count-hooks.sh unavailable; reported below
      if (n !== TRUTH[noun]) {
        staleCounts.push({ rel, line: idx + 1, said: n, noun, actual: TRUTH[noun], text: line.trim().slice(0, 110) });
      }
      break;
    }

    for (const [re, noun] of SPLIT_CLAIM) {
      const c = line.match(re);
      if (!c) continue;
      const n = Number(c[1]);
      if (n !== TRUTH_SPLIT[noun]) {
        staleCounts.push({ rel, line: idx + 1, said: n, noun, actual: TRUTH_SPLIT[noun], text: line.trim().slice(0, 110) });
      }
    }
  });
}

console.log(`Docs-site drift: ${files.length} MDX files`);
console.log(
  `Ground truth (derived): ${TRUTH.skills} skills, ${TRUTH.agents} agents, ` +
    `${TRUTH.hooks ?? 'hooks UNAVAILABLE (count-hooks.sh failed)'} hooks; ` +
    `${TRUTH_SPLIT.commands} commands + ${TRUTH_SPLIT.references} references\n`,
);
console.log(
  `Non-invocable /ork: commands: ${nonInvocable.length} (baseline ${NON_INVOCABLE_BASELINE})`,
);

if (deadRefs.length) {
  console.log(`== DEAD /ork: REFERENCES (${deadRefs.length}) ==`);
  console.log('   The page tells a reader to run a skill that does not exist.');
  console.log('   Fix the name, or — if the absence is deliberate — add it to');
  console.log('   KNOWN_ABSENT in this file with a reason.\n');
  for (const d of deadRefs) console.log(`   ${d.rel}:${d.line}  ork:${d.name}\n      ${d.text}`);
}

if (staleCounts.length) {
  console.log(`\n== STALE PLUGIN-WIDE TOTALS (${staleCounts.length}) ==`);
  for (const s of staleCounts) {
    console.log(`   ${s.rel}:${s.line}  says ${s.said} ${s.noun}, actual ${s.actual}\n      ${s.text}`);
  }
}

// Ratchet: fail only when the backlog GROWS. A hard zero would report a
// regression that did not happen, and a gate that always fails gets ignored.
const ratchetBroken = nonInvocable.length > NON_INVOCABLE_BASELINE;
if (ratchetBroken) {
  console.log(
    `\n== NON-INVOCABLE COMMANDS UP (${nonInvocable.length} > ${NON_INVOCABLE_BASELINE}) ==`,
  );
  console.log('   These render as /ork:<name> but the skill is user-invocable: false,');
  console.log('   so a reader who types them gets nothing.\n');
  for (const n of nonInvocable) console.log(`   ${n.rel}:${n.line}  /ork:${n.name}`);
}

if (missingPages.length) {
  console.log(`\n== USER-INVOCABLE SKILLS WITH NO REFERENCE PAGE (${missingPages.length}) ==`);
  console.log('   The generator emits one page per skill; a missing page means the');
  console.log('   docs build did not run or the output was pruned. Re-run');
  console.log('   scripts/build-docs.sh and commit the result.\n');
  for (const s of missingPages) console.log(`   /ork:${s} has no reference/skills/${s} page`);
}

if (overBudgetPages.length) {
  console.log(`\n== REFERENCE PAGES OVER THE PAGE-TOKEN BUDGET (${overBudgetPages.length}) ==`);
  console.log(`   User-invocable skill pages must stay under ${PAGE_BUDGET_BYTES} bytes`);
  console.log('   (~25K tokens, the ceiling ora.ai scores against). The generator');
  console.log('   splits oversized skills; a hit means a page escaped the split.\n');
  for (const p of overBudgetPages) console.log(`   ${p.rel}: ${p.bytes} bytes`);
}

if (
  deadRefs.length ||
  staleCounts.length ||
  ratchetBroken ||
  missingPages.length ||
  overBudgetPages.length
) {
  console.log(
    `\nFAILED: ${deadRefs.length} dead references, ${staleCounts.length} stale totals, ` +
      `non-invocable ${nonInvocable.length}/${NON_INVOCABLE_BASELINE}, ` +
      `${missingPages.length} missing pages, ${overBudgetPages.length} over budget`,
  );
  process.exit(1);
}

console.log(
  `SUCCESS: every /ork: reference resolves, every plugin-wide total matches src/, ` +
    `every user-invocable skill has an in-budget reference page ` +
    `(${KNOWN_ABSENT.size} deliberate absences allowlisted)`,
);
process.exit(0);
