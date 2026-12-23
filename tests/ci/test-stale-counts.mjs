#!/usr/bin/env node
/**
 * The stale-count scan (#5827): check-docs-facts reads EVERY tracked file, not an inclusion list.
 *
 * Before: only 14 GOVERNED pages and the docs content were read, so "36 agents" in a component,
 * a lib comment, a skill reference or a script outlived the 33-agent tree. This file pins:
 *   A. the detector, table-driven: an unqualified claim is compared with the TOTAL; a subtotal
 *      passes only when the text names the subset; hooks have no lower bound; inline formatting
 *      does not hide a claim; an ignore marker needs a reason of two or more words;
 *   B. the gate end to end on a scratch git copy of the tree: the clean copy passes; a stale count
 *      planted in files the old inclusion list never covered fails (and names the file), in any
 *      docs/<dir>/ that is not a known frozen path, in a file of any extension; a binary file is
 *      skipped by content; an oversized text file is reported; a malformed marker is reported;
 *   C. the real tree passes (the clean-tree control CI relies on);
 *   D. the EXCLUDED list cannot rot: every entry has a reason and an example path that it, and
 *      only it, excludes in a fixture; every plain path entry names a TRACKED path, so a clean
 *      checkout agrees with a dev tree (a generated, uncommitted file is not "still there");
 *   E. docs.yml runs the gate on every PR, outside the docs path filter, and the required build
 *      check fails when it did not succeed.
 * Review round 3 (Codex HOLD on 6025d467): each numbered finding has cases tagged [F1]..[F6].
 * Review round 4 (HOLD on 897305f0): claim or usage is read from context before size, so a small
 * or zero catalog total ("ships 14 skills") fails; cases tagged [R4].
 * Design pass after the r2, r3 and r4 HOLDs: the default is inverted. Every count of a catalog
 * noun is a claim at any size; only the tested usage list or a reasoned marker exempts it; there
 * is no size cutoff and no neutral bucket. Cases tagged [R5]; every usage phrase has one.
 * Round 4 findings at c390bd22, cases tagged [R6], each failing before its fix: F1 a usage phrase
 * or run row governs only its own count, and catalog phrasing next to a count wins; F2 column
 * zero is read against its header; F3 history means an identified section in a markdown file,
 * and compat-table markers count only in the two files the compat test pins; F4 any digit width,
 * and a claim wrapped across a line break inside one paragraph.
 * Review of r6 (two README lines main rejects and r6 accepted), cases tagged [R7]: a unit word
 * exempts a number only when it is the counted noun ("14 characters"), not when it describes a
 * catalog noun ("14 character design agents"); an ignore reason that starts with *, /, > or - is
 * invalid, as on main, and the two-word check sits on top.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as lib from '../../scripts/lib/count-literals.mjs';

const { EXCLUDED, expectedFrom, liveFiles, staleClaimsInText, starterSizeOf } = lib;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { computeFacts, flatFacts } = require(join(ROOT, 'scripts/lib/site-facts.js'));
let failed = 0;
let passed = 0;
const ok = (label) => { passed++; console.log(`PASS: ${label}`); };
const bad = (label, detail = '') => { failed++; console.error(`FAIL: ${label}${detail ? `\n${detail}` : ''}`); };

// ── A. Detector ──────────────────────────────────────────────────────────────
// A fixed fake tree so the table does not move when the real catalog does. Shaped like the real
// one: 35 skills (28 invocable), 30 agents (18 sonnet, 25 grant context7, 19 only context7),
// 9 hooks (8 global, 2 on PostToolUse), 28 commands.
const FLAT = {
  skills: 35, 'skills.total': 35, 'skills.invocable': 28, references: 7,
  agents: 30, 'agents.total': 30, 'agents.byModel.sonnet': 18, 'agents.byModel.opus': 4,
  'mcpGrant.context7': 25, 'mcpOnly.context7': 19,
  hooks: 9, 'hooks.total': 9, 'hooks.global': 8, 'hooks.byEvent.PostToolUse': 2, 'hooks.events': 7,
  commands: 28, rules: 19,
};
const EXPECT = expectedFrom(FLAT, 8);
// [label, text, want number of findings]
const CASES = [
  ['stale agents total', 'OrchestKit ships 36 agents.', 1],
  ['stale hooks total', 'All 163 hooks are async.', 1],
  ['stale skills total', 'A catalog of 107 skills.', 1],
  ['stale wrappers total', '| Commands | 36 wrappers |', 1],
  ['stale commands total', 'Run any of the 43 commands.', 1],
  ['stale plus sign', '100+ skills across the plugin', 1],
  ['stale starter after the word', 'Starter 12 from measured installs', 1],
  ['stale starter lower case', 'pull the skills.sh starter 12 into any agent', 1],
  ['stale starter before the word', 'the 12 starter skills', 1],
  ['stale starter with a skill count', 'The skills.sh starter (12 skills) installs into agents', 1],
  ['two stale claims on one line', '107 skills, 36 agents and 163 hooks', 3],
  ['current skills total passes', 'OrchestKit ships 35 skills.', 0],
  ['current agents total passes', '30 agents grant tools.', 0],
  ['current hooks total passes', '9 hooks in all.', 0],
  ['current wrapper total passes', '28 wrappers', 0],
  ['current starter passes', 'Starter 8 from measured installs', 0],
  // [F1] totals, not any member of the family.
  ['[F1] review repro: an unqualified subtotal and a small hook count both fail', 'OrchestKit ships 10 hooks and 25 agents', 2],
  ['[F1] a hook count below 20 is a total claim', 'The plugin registers 12 hooks.', 1],
  ['[F1] an unqualified number equal to a subtotal fails', 'OrchestKit ships 28 skills.', 1],
  ['[F1] the global subtotal fails without its qualifier', 'All 8 hooks run on every session.', 1],
  ['[F1] a named subset passes while it is true', '25 agents grant context7', 0],
  ['[F1] the same subset fails the day it moves', '29 agents grant context7', 1],
  ['[F1] a named subset with the wrong number fails', '25 agents run on sonnet', 1],
  ['[F1] qualifier between number and noun: true', '18 sonnet agents and 8 global hooks', 0],
  ['[F1] qualifier between number and noun: stale', '19 sonnet agents and 7 global hooks', 2],
  ['[F1] user-invocable subset', '28 user-invocable skills', 0],
  ['[F1] only-context7 subset', '19 agents use only context7', 0],
  ['[F1] per-event subset', '2 hooks fire on PostToolUse', 0],
  ['[F1] a qualifier that names no fact of the noun stays a total claim', '29 agents ship in the box', 1],
  ['small skill and agent counts are usage', 'Spawn 5 agents in parallel with 12 skills loaded', 0],
  // [R4] claim or usage is decided from context first; a catalog claim is compared at any size.
  ['[R4] review repro: ships 14 skills', 'OrchestKit ships 14 skills.', 1],
  ['[R4] review repro: ships 14 agents', 'OrchestKit ships 14 agents.', 1],
  ['[R4] review repro: ships 14 commands', 'OrchestKit ships 14 commands.', 1],
  ['[R4] zero is a catalog claim too', 'OrchestKit ships 0 hooks.', 1],
  ['[R4] zero skills after includes', 'The plugin includes 0 skills.', 1],
  ['[R4] small total in OrchestKit', 'There are 12 agents in OrchestKit.', 1],
  ['[R4] small total after has, comes with, all', 'It has 3 skills, comes with 4 agents and runs all 5 commands', 3],
  ['[R4] small total in a heading that names the catalog', '## The OrchestKit catalog: 12 agents', 1],
  ['[R5] a heading about one run is a claim outside a skill\'s docs', '### Phase 4: Parallel Implementation (5 Agents)', 1],
  ['[R4] small total in a table row that names the plugin', '| Plugin total | 12 agents |', 1],
  ['[R5] a tier row is a claim outside a skill\'s docs', '| Tier 2 | 4 agents |', 1],
  ['[R4] possessive catalog', "OrchestKit's 14 skills", 1],
  ['[R4] control: up to 14 agents per run passes', 'up to 14 agents per run', 0],
  ['[R4] all N is a catalog claim', 'Browse all 14 skills.', 1],
  ['[R4] control: all N scoped to a run is usage', 'Launch ALL 5 agents in ONE message', 0],
  ['[R4] control: all N in a scope row is usage', '| Full-stack | All 6 agents |', 0],
  ['[R4] control: agent hooks are hooks of a kind, not agents', 'All 14 agent hooks were blockers', 0],
  ['[R4] control: a large usage count is usage', 'it spawns 25 agents in parallel', 0],
  ['[R4] control: the agents it uses', 'the 4 agents it uses are listed below', 0],
  ['[R4] control: a usage table cell stays usage', '| fan-out | up to 6 agents per wave |', 0],
  ['[R4] control: catalog phrasing with the true total passes', 'OrchestKit ships 35 skills, 30 agents, 28 commands and 9 hooks.', 0],
  ['[R5] unknown means claim: printed zero counts are claims', 'it printed 0 skills, 0 hooks', 2],
  ['a version before hooks is not a count', 'Zustand slices or React 19 hooks', 0],
  ['hook events are not hooks', 'the 19 hook events have payload classes', 0],
  ['hooks.json entries are not hooks', '(2 hooks.json entries collapsed into 1)', 0],
  ['hook processes are not hooks', 'now starts 2 hook processes instead of 3', 0],
  ['eval runs are not catalog agents', 'the suite is 23 cases, 46 agent runs per pass', 0],
  ['tool calls are not catalog agents', 'out of 481 Agent calls', 0],
  ['thousands separator: each bound governs its own count', 'at most 1,024 hooks and at most 4,096 skills', 0],
  ['[R6] a bound governs its own count only, not the next one', 'at most 1,024 hooks and 4,096 skills', 1],
  ['version is not a count', 'Claude Code 2.1.200 skills', 0],
  ['url is not a count', 'see https://example.com/36-agents and [guide](/docs/36agents)', 0],
  ['date is not a count', 'On 2026-12-04 the agents were recounted.', 0],
  ['stamped marker is not a count', '<!--ork:agents-->36<!--/ork--> agents', 0],
  // [F4] the marker needs a substantive reason, and a malformed one is itself a finding.
  ['ignore marker with a reason', 'Devin lists 76 skills <!-- docs-facts-ignore: dated Devin measurement -->', 0],
  ['ignore marker with a reason in a line comment', '// 76 skills on Devin. docs-facts-ignore: third-party marketplace figure', 0],
  ['bare ignore marker: claim and marker both reported', 'The old roster had 36 agents docs-facts-ignore', 2],
  ['[F4] empty quoted reason: claim and marker both reported', '36 agents // docs-facts-ignore: ""', 2],
  ["[F4] empty single-quoted reason", "36 agents // docs-facts-ignore: ''", 2],
  ['[F4] placeholder reason', '36 agents <!-- docs-facts-ignore: <reason> -->', 2],
  ['[F4] punctuation reason', '36 agents {/* docs-facts-ignore: ... */}', 2],
  ['[F4] one-word reason', '36 agents <!-- docs-facts-ignore: dated -->', 2],
  ['[F4] a malformed marker on a line with no claim is still reported', 'nothing here // docs-facts-ignore: ""', 1],
  // [F5] inline formatting does not hide a claim.
  ['[F5] backticks around the number', '`999` agents', 1],
  ['[F5] backticks around the claim', 'the plugin has `999 agents`', 1],
  ['[F5] bold number', '**999** agents', 1],
  ['[F5] emphasis number', '_999_ agents and *999* skills', 2],
  ['[F5] link text', 'read about [999 agents](https://example.com/x)', 1],
  ['[F5] link around the number', '[999](https://example.com/x) agents', 1],
  ['[F5] inline html', '<code>999</code> agents and <strong>999</strong> hooks', 2],
  ['[F5] formatted but true passes', '`30` agents and **9** hooks', 0],
  ['snake_case identifiers keep their underscores', 'agent_999 agents_dir', 0],
  // [R5] the reviewer's probes after r4: each one fails the gate.
  ['[R5] probe: two wrong counts after one right one, both reported', 'OrchestKit ships 35 skills, 14 agents and 14 commands.', 2],
  ['[R5] probe: name, colon, count', 'OrchestKit: 14 skills', 1],
  ['[R5] probe: hyphen form', 'OrchestKit is a 14-skill plugin.', 1],
  ['[R5] probe: frontmatter description', '---\ntitle: Catalog\ndescription: 14 skills\n---\n', 1],
  ['[R5] probe: table row under a catalog heading', '## OrchestKit catalog\n\n| What | Count |\n|---|---|\n| Skills | 14 |', 1],
  ['[R5] probe control: up to 14 agents per run passes', 'up to 14 agents per run', 0],
  // [R5] no size cutoff, no neutral bucket: a bare small count is a claim.
  ['[R5] a bare small count is a claim', 'There are 12 skills here.', 1],
  ['[R5] a count with no context is a claim', '3 agents', 1],
  ['[R5] hyphen forms of every noun', 'a 14-agent, 3-hook, 9-command build', 3],
  ['[R5] hyphen form with the true total passes', 'a 35-skill, 30-agent plugin', 0],
  ['[R5] a hyphen joins the number to the noun only', 'a 3-phase skill and a 10-Minute Hook', 0],
  ['[R5] one word between number and noun is still a count', 'OrchestKit ships 14 core skills and 22 of 36 ork agents', 2],
  ['[R5] a function word or unit in between is not', 'an HTML 404 so agents get JSON; the 5 s hook timeout; a 90 character command', 0],
  ['[R5] a table with the noun as a column header', '| Plugin | Skills | Agents |\n|---|---|---|\n| OrchestKit | 14 | 30 |', 1],
  ['[R5] a table row label with a qualifier', '| Sonnet agents | 18 |\n| Opus agents | 5 |', 1],
  ['[R5] a true table row passes', '| Skills | 35 |\n| Agents | 30 |\n| Hooks | 9 |', 0],
  ['[R5] reference skills are a named subset', '7 Reference Skills and 8 reference skills', 1],
  // [R5] the usage list, one case per phrase.
  ['[R5] usage: at least', 'recommended for at least 3 agents', 0],
  ['[R5] usage: comparison operators', 'Star: < 3 agents; Mesh: >= 3 agents', 0],
  ['[R5] usage: more than', 'if analysis suggests more than 5 agents, merge roles', 0],
  ['[R5] usage: top N', 'Quick Start: Top 5 Agents, top 5 skills', 0],
  ['[R5] usage: using, remaining', 'continues using the remaining 6 agents', 0],
  ['[R5] usage: across N phases', 'from 17 agents across 4 phases to 14 agents across 3 phases', 0],
  ['[R5] usage: run verbs after the noun', '3 agents implementing modules; 3 agents investigating; 6 agents evaluate; 6 agents validate; 3 agents collaborated', 0],
  ['[R5] usage: the run itself', 'a 7-agent read-only fan-out, a 3-agent brainstorm, the 5-agent parallel fan-out, a 12-agent ceiling', 0],
  ['[R5] usage: parallel in the middle', 'Cost for 3 parallel agents; 5 background agents', 0],
  ['[R5] a step label is not a count', 'launch it with the Phase 2 agents; Tier 2 skill indexes; (Phase 0 agents)', 0],
  ['[R5] a singular noun counting another thing', '15 skill pages, 3 agent spawns, 13 command prefixes, 0 skill entries, 10+ agent batches', 0],
  ['[R5] React hooks are not plugin hooks', '14 useState hooks and 2 useEffect hooks', 0],
  ['[R5] a catalog noun in the middle names a kind', 'All 14 agent hooks; 4 command hooks', 0],
  ['[R5] the starter word hands the count to the starter rule', 'the starter 8 skills; an 8-skill starter', 0],
  ['[R5] the starter rule still fails a wrong starter', 'an 12-skill starter', 1],
  ['[R5] a changelog section is history', '## Registry changelog\n\n36 agents then.\n\n### 2026-07-01\n\n107 skills then.', 0],
  ['[R5] a changelog section ends at the next heading of its level', '## Registry changelog\n\n36 agents then.\n\n## Today\n\n36 agents now.', 1],
  // [R6] round 4 findings at c390bd22, each failing before this change.
  // F1: a usage phrase governs the count it describes; catalog phrasing next to a count wins.
  ['[R6] F1 probe: a bound before a catalog claim', 'Up to 14 skills ship with OrchestKit', 1],
  ['[R6] F1: a bound after the ship verb', 'OrchestKit ships up to 14 agents.', 1],
  ['[R6] F1: N agents in OrchestKit, with a usage phrase earlier on the line', 'It spawns 5 agents per run; there are 14 agents in OrchestKit.', 1],
  ['[R6] F1: all N scoped to a run only within its own clause', 'Launch the review. OrchestKit has all 14 skills.', 1],
  ['[R6] F1 control: up to 14 agents per run passes', 'up to 14 agents per run', 0],
  ['[R6] F1 control: all N in the clause that launches them', 'Launch ALL 5 agents in ONE message', 0],
  // F2: column zero is read against its header like any other column.
  ['[R6] F2 probe: a count in column zero under a catalog header', '| Skills | Platform |\n|---|---|\n| 14 | OrchestKit |', 1],
  ['[R6] F2 control: a true count in column zero passes', '| Skills | Platform |\n|---|---|\n| 35 | OrchestKit |', 0],
  // F3: history is an identified section, not any heading that says "changelog".
  ['[R6] F3 probe: a heading that mentions the changelog is not history', '## How to read the changelog\n\nOrchestKit ships 14 skills.', 1],
  ['[R6] F3: a What\'s New section is history', '## What\'s New\n\n36 agents then.\n\n## Install\n\n36 agents now.', 1],
  ['[R6] F3: a version history section is history', '## OrchestKit Version History\n\n36 agents then.', 0],
  ['[R6] F3: a registry changelog heading with a dated note is history', '## Registry changelog (archived, 2026-07-18)\n\n36 agents then.', 0],
  // F4: any digit width, and a claim wrapped across a line break inside one paragraph.
  ['[R6] F4: a wide starter with its noun', 'the starter (10000 skills); a 10000-skill starter', 2],
  ['[R6] F4 control: a year next to the starter word', 'A starter 2026 note.', 0],
  ['[R6] F4 probe: five digits','OrchestKit ships 10000 skills.', 1],
  ['[R6] F4: a thousands separator', 'OrchestKit ships 10,000 skills.', 1],
  ['[R6] F4 probe: a claim wrapped across a line break', 'OrchestKit ships 14\ncore skills.', 1],
  ['[R6] F4: wrapped with the bare noun', 'The catalog holds 14\nagents today.', 1],
  ['[R6] F4: a usage bound on the line before still governs', 'Each review runs up to\n14 agents per run.', 0],
  ['[R6] F4: a true wrapped claim passes', 'OrchestKit ships 35\nskills.', 0],
  ['[R6] F4 control: a blank line ends the paragraph', 'OrchestKit ships 14\n\nskills are listed below.', 0],
  ['[R6] F4 control: a list item starts a new block', 'Totals: 14\n- skills are listed below', 0],
];
// [R6] Path-scoped rules: history sections only in markdown, generated regions only in the files
// tests/unit/test-compat-table.mjs pins.
const COMPAT = '<!-- compat-table:start (generated) -->\n| Host | Skills |\n|---|---|\n| Codex | 9 |\n<!-- compat-table:end -->\n';
const FILE_CASES = [
  ['F3 probe: a shell comment naming the changelog is not a history heading', '# Generate changelog timeline data\necho "OrchestKit ships 14 skills."', 'scripts/build-plugins.sh', 1],
  ['F3: a changelog-like heading in a .ts file is not markdown', '## Registry changelog\n// 36 agents', 'docs/site/lib/x.ts', 1],
  ['F3 control: a registry changelog section in a markdown file is history', '## Registry changelog\n\n36 agents then.', 'src/hooks/README.md', 0],
  ['F3 compat region in README.md is not read', `${COMPAT}35 skills`, 'README.md', 0],
  ['F3 compat region in the pinned guide is not read', `${COMPAT}35 skills`, 'docs/site/content/docs/guides/orchestkit-on-pi-codex-cursor.mdx', 0],
  ['F3 probe: compat markers anywhere else are read', `${COMPAT}35 skills`, 'docs/site/content/docs/guides/other.mdx', 1],
  ['F3: compat markers in a bare text are read', `${COMPAT}35 skills`, '', 1],
  ['F4: a wrapped claim is not joined across a code fence', '```\nOrchestKit ships 14\n```\nskills', 'docs/x.md', 0],
];
// [R5] Run rows count what one step, effort level or preset uses, but only in a skill's own docs.
const RUN_DOC_CASES = [
  ['a Phase heading in a skill', '### Phase 4: Parallel Implementation (5 Agents)', 'src/skills/implement/SKILL.md', 0],
  ['a Tier row in a skill', '| Tier 2 | 4 agents |', 'src/skills/implement/SKILL.md', 0],
  ['an effort row in a skill', '| **high** (default) | Full RCA | 5 agents |', 'src/skills/fix-issue/SKILL.md', 0],
  ['a preset row in a skill', '| Preset | Skills | Agents |\n|---|---|---|\n| **lite** | 8 | 0 |', 'src/skills/setup/SKILL.md', 0],
  ['a Phase heading in a skill spotlight', '### Phase 6: Integration and Validation (4 Agents)', 'docs/site/content/docs/skills/spotlights/implement.mdx', 0],
  ['a Phase heading in the generated skill reference', '### Phase 6 (4 Agents)', 'docs/site/content/docs/reference/skills/implement/index.mdx', 0],
  ['control: an effort row outside a skill', '| **high** | 5 agents |', 'docs/site/content/docs/guide.mdx', 1],
  ['control: a preset row outside a skill', '| Preset | Skills |\n|---|---|\n| **lite** | 8 |', 'README.md', 1],
  ['control: a catalog claim inside a skill', 'OrchestKit ships 14 skills.', 'src/skills/setup/SKILL.md', 1],
  ['control: a catalog table inside a skill', '| Skills | 14 |', 'src/skills/setup/SKILL.md', 1],
  // [R6] F1: a run row is usage per count; catalog phrasing in the same row is still a claim.
  ['[R6] F1 probe: a Phase heading that states the catalog, in the setup skill', '## Phase 2: OrchestKit ships 14 agents', 'src/skills/setup/SKILL.md', 1],
  ['[R6] F1: the same heading in the generated skill reference', '## Phase 2: OrchestKit ships 14 agents', 'docs/site/content/docs/reference/skills/setup/index.mdx', 1],
  ['[R6] F1 control: a Phase heading counting its own run', '## Phase 2: Spawn (5 agents)', 'src/skills/setup/SKILL.md', 0],
];
// [#5850] Spelled-out counts and rule counts. Both are read only in catalog phrasing: measured on
// the live tree, unrestricted words flagged 55 lines and rules 189, almost all ordinary prose.
CASES.push(
  ['[#5850] word: fourteen agents', 'OrchestKit ships fourteen agents.', 1],
  ['[#5850] word: hyphenated, plugin subject', 'The plugin has forty-two skills.', 1],
  ['[#5850] word: tens and ones with a space', 'OrchestKit includes twenty one hooks.', 1],
  ['[#5850] word: hyphen noun', 'OrchestKit ships a fourteen-skill catalog.', 1],
  ['[#5850] word: noun first, ship phrase after', 'Forty agents ship with OrchestKit.', 1],
  ['[#5850] word: capitalised, bold', 'OrchestKit ships **Fourteen** agents.', 1],
  ['[#5850] word: the true total passes', 'OrchestKit ships thirty agents.', 0],
  ['[#5850] word: the true total in hyphen form passes', 'OrchestKit ships thirty-five skills.', 0],
  ['[#5850] word: two to ninety-nine only, one is prose', 'OrchestKit ships one agent.', 0],
  ['[#5850] word: ordinary prose is not a catalog claim', 'Two agents typing into the same folder overwrite each other.', 0],
  ['[#5850] word: usage after the noun', 'Run these two agents in parallel.', 0],
  ['[#5850] word: usage list still works', 'Spawn five agents at once.', 0],
  ['[#5850] word: the agents it uses', 'The three agents it uses are listed below.', 0],
  ['[#5850] word: a hook kind is not the catalog', 'OrchestKit ships three agent hooks.', 0],
  ['[#5850] word: other subject with has', 'The review has fourteen agents.', 0],
  ['[#5850] word: a subset the text names passes', 'OrchestKit ships eighteen sonnet agents.', 0],
  ['[#5850] word: a wrong subset fails', 'OrchestKit ships twenty sonnet agents.', 1],
  ['[#5850] word: bound beats nothing, catalog phrasing wins', 'OrchestKit ships up to fourteen skills.', 1],
  ['[#5850] rules: 999 rules', 'OrchestKit ships 999 rules.', 1],
  ['[#5850] rules: the true total passes', 'OrchestKit ships 19 rules.', 0],
  ['[#5850] rules: word form', 'The plugin includes nineteen rules.', 0],
  ['[#5850] rules: word form, wrong', 'The plugin includes ninety rules.', 1],
  ['[#5850] rules: ship phrase after the noun', '999 rules ship with OrchestKit.', 1],
  ['[#5850] rules: exports', 'OrchestKit exports 12 rules to Cursor.', 1],
  ['[#5850] rules: a skill rule list is not the catalog', '**Total: 9 rules across 8 categories**', 0],
  ['[#5850] rules: a section heading is not the catalog', '## 2. Communication (communication) — HIGH — 1 rule', 0],
  ['[#5850] rules: a kind of rule is not the catalog', 'OrchestKit ships 26 deny rules.', 0],
  ['[#5850] rules: other subject', 'The skill has 6 rules.', 0],
  ['[#5850] rules: inline formatting does not hide it', 'OrchestKit ships **`999`** rules.', 1],
);
for (const [label, text, want] of CASES) {
  const got = staleClaimsInText(text, EXPECT).length;
  if (got === want) ok(`${label} (${got})`);
  else bad(`${label}: want ${want}, got ${got}`, JSON.stringify(staleClaimsInText(text, EXPECT)));
}
for (const [label, text, rel, want] of RUN_DOC_CASES) {
  const got = staleClaimsInText(text, EXPECT, rel).length;
  if (got === want) ok(`[R5] ${label} (${got})`);
  else bad(`[R5] ${label}: want ${want}, got ${got}`, JSON.stringify(staleClaimsInText(text, EXPECT, rel)));
}
for (const [label, text, rel, want] of FILE_CASES) {
  const got = staleClaimsInText(text, EXPECT, rel).length;
  if (got === want) ok(`[R6] ${label} (${got})`);
  else bad(`[R6] ${label}: want ${want}, got ${got}`, JSON.stringify(staleClaimsInText(text, EXPECT, rel)));
}
// With no starter size known (a tree without host-installs.ts) the starter rule stays quiet.
if (staleClaimsInText('Starter 12', expectedFrom(FLAT, null)).length === 0) ok('no starter size known: the starter rule is skipped');
else bad('starter rule fired without a known starter size');

// ── A2. [R7] Unit words and ignore reasons ───────────────────────────────────
for (const [line, want] of [
  // The unit describes the catalog noun: a count.
  ['OrchestKit ships 14 character design agents.', 1],
  ['OrchestKit ships 14 character agents.', 1],
  ['OrchestKit ships 14 character-design agents.', 1],
  ['OrchestKit ships 14 **character** design agents.', 1],
  ['OrchestKit ships 14 characters design agents.', 1],
  ['OrchestKit ships 14 line agents.', 1],
  ['OrchestKit ships 14 token budget skills.', 1],
  // The unit is what is counted: a measure.
  ['The limit is 14 characters.', 0],
  ['Subject under 72 characters. The skill enforces it.', 0],
  ['Roughly 1,200 tokens for skills.', 0],
  ['A 50 ms hook budget.', 0],
  ['A 30 second hook timeout.', 0],
  ['Keep it to 14 lines per agent.', 0],
]) {
  const got = lib.literalsInLine(line).length;
  if (got === want) ok(`[R7] ${want ? 'count' : 'measure'}: "${line}"`);
  else bad(`[R7] "${line}": ${got} literals, want ${want}`);
}
for (const [text, want] of [
  ['14 character agents', 1],
  ['14 line skills', 1],
  ['a 90 character command', 0],
  ['the 30 second hook timeout', 0],
]) {
  const got = staleClaimsInText(text, expectedFrom(FLAT, null)).length;
  if (got === want) ok(`[R7] every-file scan, ${want ? 'claim' : 'measure'}: "${text}"`);
  else bad(`[R7] every-file scan "${text}": ${got} claims, want ${want}`);
}
for (const [marker, want] of [
  ['docs-facts-ignore: > verified example', false],
  ['docs-facts-ignore: - verified example', false],
  ['docs-facts-ignore: * verified example', false],
  ['docs-facts-ignore: / verified example', false],
  ['docs-facts-ignore:> verified example', false],
  ['docs-facts-ignore: > verified example docs-facts-ignore: verified example', false],
  ['<!-- docs-facts-ignore: -->', false],
  ['docs-facts-ignore: verified', false],
  ['docs-facts-ignore: verified example', true],
  ['{/* docs-facts-ignore: dated sample */}', true],
]) {
  if (lib.hasIgnoreReason(marker) === want) ok(`[R7] reason ${want ? 'valid' : 'invalid'}: "${marker}"`);
  else bad(`[R7] reason "${marker}" should be ${want ? 'valid' : 'invalid'}`);
}

// ── B. The gate on a scratch git copy of the tree ────────────────────────────
const SCRATCH = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ork-stale-counts-'));
const GATE = join(ROOT, 'scripts/check-docs-facts.mjs');
const COPY = [
  'bin/count-hooks.sh', 'src/agents', 'src/skills', 'src/rules', 'src/shared/rules', 'src/hooks/hooks.json', 'manifests/ork.json',
  'shared/cc-support.json', 'package.json', 'plugins/ork-guards/hooks/hooks.json',
  'docs/site/content/docs', 'docs/site/lib/generated/site-facts.ts', 'docs/site/lib/host-installs.ts',
  'docs/site/lib/host-support.ts', 'docs/site/components/setup-wizard.tsx', 'plugins/ork/.cursor-plugin',
  'README.md', 'CHANGELOG.md', 'configs/docs-facts-baseline.json', '.claude-plugin/marketplace.json',
];
const MAIN_REJECTS = [
  'OrchestKit ships 14 character design agents.',
  'OrchestKit ships 14 agents. docs-facts-ignore: > verified example',
  'OrchestKit ships 14 agents. docs-facts-ignore: - verified example',
  'OrchestKit ships 14 agents. docs-facts-ignore: * verified example',
  'OrchestKit ships 14 agents. docs-facts-ignore: / verified example',
  'OrchestKit ships 14 agents. <!-- docs-facts-ignore: -->',
  'OrchestKit ships 14 agents. docs-facts-ignore',
  'OrchestKit ships 14 character-design agents.',
  'OrchestKit ships 14 agents.',
  'OrchestKit ships up to 14 agents per run.',
  'Over 14 skills and hooks.',
  'Agents: 14',
  '14 of 36 agents run on opus.',
  '| Skills | 14 |',
  'It has 14 hook events.',
  'The catalog holds 14 entries.',
  'A 14-agent plugin.',
];
const at = (rel) => join(SCRATCH, rel);
const git = (...args) => execFileSync('git', ['-C', SCRATCH, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
// The scan reads what git tracks, so a planted file is added to the index (no commit needed).
function plant(rel, data) {
  mkdirSync(dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), data);
  git('add', '-f', '--', rel);
}
const gate = () => spawnSync('node', [GATE, '--root', SCRATCH], { encoding: 'utf8' });
function fresh() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const rel of COPY) {
    mkdirSync(dirname(at(rel)), { recursive: true });
    cpSync(join(ROOT, rel), at(rel), { recursive: true });
  }
  git('init', '-q');
  git('add', '-A');
}
function expectGate(label, wantRc, mustSay) {
  const r = gate();
  const out = `${r.stdout}${r.stderr}`;
  if (r.status === wantRc && (!mustSay || out.includes(mustSay))) ok(`${label} (rc ${r.status})`);
  else bad(`${label}: rc ${r.status}, want ${wantRc}${mustSay ? ` and output naming "${mustSay}"` : ''}`, out.slice(0, 3000));
}

try {
  fresh();
  expectGate('positive control: the unmodified copy passes', 0, 'live files scanned for stale totals');

  // The files below are NOT in GOVERNED and not under docs/site/content/docs: the old gate never read them.
  const PLANTED = [
    ['docs/site/components/hero.tsx', 'export const Hero = () => <p>36 agents, ready.</p>;\n'],
    ['docs/site/lib/constants.ts', '// the plugin has 163 hooks\nexport const X = 1;\n'],
    ['src/skills/commit/references/stale-note.md', 'OrchestKit has 107 skills.\n'],
    ['scripts/some-tool.mjs', "console.log('all 36 agents loaded');\n"],
    ['.claude/context/note.json', '{ "plugin": "41 commands" }\n'],
    ['docs/guide.md', 'A catalog of 115 skills.\n'],
    // [F2] docs/<dir>/ is scanned unless the dir is a known frozen path.
    ['docs/stubs/analytics-stub/README.md', 'The stub ships 999 agents.\n'],
    ['docs/templates/README.md', 'Templates for all 999 skills.\n'],
    // [F2] any extension, decided by content: an SVG title, a file with no extension, a .rb file.
    ['docs/site/public/badge.svg', '<svg xmlns="http://www.w3.org/2000/svg"><title>999 agents</title></svg>\n'],
    ['bin/some-tool', '#!/bin/sh\necho "999 hooks"\n'],
    ['packages/x/lib/thing.rb', '# 999 skills\n'],
    // [F5] formatting in a real file.
    ['docs/site/lib/formatted.md', 'OrchestKit ships `999` agents.\n'],
    // [#5850] a spelled-out count and a rule count, in files the old gate never read.
    ['docs/site/lib/spelled.md', 'OrchestKit ships fourteen agents.\n'],
    ['docs/site/lib/rules-claim.md', 'OrchestKit ships 999 rules.\n'],
  ];
  for (const [rel, text] of PLANTED) {
    fresh();
    plant(rel, text);
    expectGate(`a stale count in ${rel} fails`, 1, `${rel}:`);
  }

  // [F1] the review repro, end to end.
  fresh();
  plant('docs/site/lib/ships.ts', '// OrchestKit ships 10 hooks and 25 agents\n');
  expectGate('[F1] "ships 10 hooks and 25 agents" fails end to end', 1, 'docs/site/lib/ships.ts:1');

  // [R4] the review repro, end to end on the real catalog: small catalog totals fail, usage passes.
  for (const [n, text] of [['skills', 'OrchestKit ships 14 skills.'], ['agents', 'OrchestKit ships 14 agents.'], ['commands', 'OrchestKit ships 14 commands.'], ['hooks', 'OrchestKit ships 0 hooks.']]) {
    fresh();
    plant(`docs/site/lib/small-${n}.md`, `${text}\n`);
    expectGate(`[R4] "${text}" fails end to end`, 1, `docs/site/lib/small-${n}.md:1`);
  }
  fresh();
  plant('docs/site/lib/usage.md', 'The skill runs up to 14 agents per run.\n');
  expectGate('[R4] control: "up to 14 agents per run" passes end to end', 0);

  // [R5] the reviewer's probes after r4, end to end on the real catalog: each fails, with its line.
  const PROBES = [
    ['docs/site/lib/probe-list.md', 'OrchestKit ships 35 skills, 14 agents and 14 commands.\n', ['probe-list.md:1:', 'states "14 agents"', 'states "14 commands"']],
    ['docs/site/lib/probe-colon.md', 'OrchestKit: 14 skills\n', ['probe-colon.md:1:']],
    ['docs/site/lib/probe-hyphen.md', 'OrchestKit is a 14-skill plugin.\n', ['probe-hyphen.md:1:']],
    ['docs/site/content/docs/guides/probe-frontmatter.mdx', '---\ntitle: Probe\ndescription: 14 skills\n---\n\nBody.\n', ['probe-frontmatter.mdx:3:', 'states "14 skills"']],
    ['docs/site/lib/probe-table.md', '## OrchestKit catalog\n\n| What | Count |\n|---|---|\n| Skills | 14 |\n', ['probe-table.md:5:']],
  ];
  for (const [rel, text, says] of PROBES) {
    fresh();
    plant(rel, text);
    const r = gate();
    const out = `${r.stdout}${r.stderr}`;
    const missing = says.filter((w) => !out.includes(w));
    if (r.status === 1 && missing.length === 0) ok(`[R5] probe in ${rel} fails end to end (rc 1)`);
    else bad(`[R5] probe in ${rel}: rc ${r.status}, missing ${JSON.stringify(missing)}`, out.slice(0, 3000));
  }
  fresh();
  plant('docs/site/lib/probe-usage.md', 'Each review runs up to 14 agents per run.\n');
  expectGate('[R5] probe control: "up to 14 agents per run" passes end to end', 0);

  // [R6] the four round-4 findings, end to end on the real catalog.
  const R6_PROBES = [
    ['docs/site/lib/r6-bound.md', 'Up to 14 skills ship with OrchestKit.\n', 'r6-bound.md:1:'],
    ['src/skills/setup/references/r6-phase.md', '## Phase 2: OrchestKit ships 14 agents\n', 'r6-phase.md:1:'],
    ['docs/site/lib/r6-col0.md', '| Skills | Platform |\n|---|---|\n| 14 | OrchestKit |\n', 'r6-col0.md:3:'],
    ['scripts/r6-build.sh', '# Generate changelog timeline data\necho "OrchestKit ships 14 skills."\n', 'r6-build.sh:2:'],
    ['docs/site/lib/r6-read.md', '## How to read the changelog\n\nOrchestKit ships 14 skills.\n', 'r6-read.md:3:'],
    ['docs/site/lib/r6-compat.md', '<!-- compat-table:start -->\n| Codex | 9 |\n<!-- compat-table:end -->\nOrchestKit ships 14 skills.\n', 'r6-compat.md:4:'],
    ['docs/site/lib/r6-wide.md', 'OrchestKit ships 10000 skills.\n', 'r6-wide.md:1:'],
    ['docs/site/lib/r6-wrap.md', 'OrchestKit ships 14\ncore skills.\n', 'r6-wrap.md:1:'],
  ];
  for (const [rel, text, says] of R6_PROBES) {
    fresh();
    plant(rel, text);
    expectGate(`[R6] probe in ${rel} fails end to end`, 1, says);
  }

  // [F2] a binary file (NUL in the head) is skipped by content, whatever its name.
  fresh();
  plant('docs/site/public/data.md', Buffer.concat([Buffer.from('999 agents\n'), Buffer.from([0, 1, 2, 3])]));
  expectGate('[F2] a binary file is skipped by content, even named .md', 0, 'binary by content');

  // [F2] an oversized text file is reported, never skipped in silence.
  fresh();
  plant('docs/site/lib/huge.ts', `${'// filler line with no counts\n'.repeat(Math.ceil((lib.MAX_BYTES + 10) / 30))}`);
  expectGate('[F2] an oversized text file is reported', 1, 'docs/site/lib/huge.ts: ');

  // An untracked file is not part of the repo: it is not read.
  fresh();
  mkdirSync(at('docs/site/lib'), { recursive: true });
  writeFileSync(at('docs/site/lib/untracked.ts'), '// 999 agents\n');
  expectGate('an untracked file is not read', 0);

  // The skills.sh starter size is compared with the -s flags in host-installs.ts.
  fresh();
  plant('docs/site/components/starter-note.tsx', 'to the starter 12.\n');
  expectGate('a stale starter size fails and names the real one', 1, 'the skills.sh starter ships');

  // Explicit exclusions stay quiet.
  for (const rel of ['CHANGELOG.md', 'docs/audits/some-audit.md', 'docs/fix--thing/index.html', 'tests/fixtures/old.sh', 'plugins/ork/skills/old.md', 'src/skills/doctor/references/version-compatibility.md']) {
    fresh();
    // CHANGELOG.md feeds the README What's New block, so a stale line is appended, not swapped in.
    const stale = '36 agents and 163 hooks, as of that release.\n';
    plant(rel, rel === 'CHANGELOG.md' ? `${readFileSync(at(rel), 'utf8')}\n${stale}` : stale);
    expectGate(`${rel} is excluded: a stale count there passes`, 0);
  }

  // An ignore marker with a reason passes anywhere; the reason is mandatory and substantive.
  fresh();
  plant('docs/site/lib/dated.ts', '// 76 skills listed on Devin <!-- docs-facts-ignore: dated measurement on Devin CLI -->\n');
  expectGate('an ignore marker with a reason exempts the line', 0);
  fresh();
  plant('docs/site/lib/undated.ts', '// 76 skills listed on Devin docs-facts-ignore\n');
  expectGate('a bare ignore marker does not exempt the line', 1, 'docs/site/lib/undated.ts:');
  fresh();
  plant('docs/site/lib/empty-reason.ts', '// 76 skills listed on Devin // docs-facts-ignore: ""\n');
  expectGate('[F4] an empty quoted reason does not exempt the line and is reported', 1, 'without a reason');
  fresh();
  plant('docs/site/lib/marker-only.ts', 'export const X = 1; // docs-facts-ignore: ""\n');
  expectGate('[F4] a malformed marker with no claim on its line fails', 1, 'docs/site/lib/marker-only.ts:1');

  // ── D. Exclusions against a fixture [F6] ──────────────────────────────────
  // Each entry's example is planted in the scratch tree with a stale count: the scan must not read
  // it, and must read the same text one directory away (so the entry is not matching everything).
  fresh();
  for (const [match, reason, example] of EXCLUDED) {
    const name = match instanceof RegExp ? match.source : match;
    if (typeof reason !== 'string' || reason.split(' ').length < 3) bad(`[F6] exclusion ${name} has no reason`);
    if (typeof example !== 'string') { bad(`[F6] exclusion ${name} has no example path`); continue; }
    if (lib.exclusionFor?.(example)?.[0] !== match) bad(`[F6] exclusion ${name}: its example ${example} is not matched by it`);
    plant(example, '999 agents\n');
  }
  plant('docs/site/lib/control.ts', '999 agents\n');
  const scanned = new Set(liveFiles(SCRATCH));
  for (const [match, , example] of EXCLUDED) {
    const name = match instanceof RegExp ? match.source : match;
    if (typeof example === 'string' && !scanned.has(example)) ok(`[F6] exclusion ${name} keeps ${example} out of the scan`);
    else bad(`[F6] exclusion ${name} does not keep its example out of the scan`);
  }
  if (scanned.has('docs/site/lib/control.ts')) ok('[F6] fixture control: a non-excluded sibling is scanned');
  else bad('[F6] fixture control: docs/site/lib/control.ts was not scanned');

  // [R7] Lines appended to the governed README.md that main's gate rejects (checked by running
  // main's gate on each) are rejected here too. One at a time, so no line hides another.
  fresh();
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const probeLine = `${readme}\n`.split('\n').length;
  const probe = (line) => writeFileSync(at('README.md'), `${readme}\n${line}\n`);
  for (const line of MAIN_REJECTS) {
    probe(line);
    expectGate(`[R7] main rejects it, so does this gate: "${line}"`, 1, `README.md:${probeLine}`);
  }
  for (const line of ['OrchestKit ships 14 agents. docs-facts-ignore: verified example', 'The limit is 14 characters.']) {
    probe(line);
    expectGate(`[R7] control, passes: "${line}"`, 0, 'live files scanned for stale totals');
  }
} finally {
  rmSync(SCRATCH, { recursive: true, force: true });
}

// [F6] A plain path entry names something git tracks, so a clean checkout and a dev tree with
// generated files agree. A generated, uncommitted file (docs/site/lib/generated/lab-data.ts) fails.
{
  const tracked = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  for (const [match] of EXCLUDED) {
    if (match instanceof RegExp) continue;
    const hit = match.endsWith('/') ? tracked.some((f) => f.startsWith(match)) : tracked.includes(match);
    if (hit) ok(`[F6] exclusion ${match} names a tracked path`);
    else bad(`[F6] exclusion ${match} names no tracked path (remove it): a clean checkout does not have it`);
  }
}

// ── C. The real tree ─────────────────────────────────────────────────────────
{
  const r = spawnSync('node', [GATE], { encoding: 'utf8' });
  const out = `${r.stdout}${r.stderr}`;
  if (r.status === 0 && out.includes('live files scanned for stale totals')) ok('the real tree passes the gate');
  else bad(`the real tree fails the gate (rc ${r.status})`, out);
  const files = liveFiles(ROOT);
  const flat = flatFacts(computeFacts(ROOT));
  const starter = starterSizeOf(ROOT);
  if (files.length > 1000) ok(`the scan reads the whole repo (${files.length} files)`);
  else bad(`the scan read only ${files.length} files`);
  if (starter === 8 && Number.isInteger(flat.skills)) ok(`the starter size comes from SKILLS_SH_STARTER (${starter})`);
  else bad(`starter size ${starter} is not the 8 -s flags of host-installs.ts`);
  // Surfaces the old inclusion list never reached are in the scan, and so are the [F2] ones.
  for (const rel of ['docs/site/lib/host-installs.ts', 'docs/site/components/setup-wizard.tsx', 'scripts/stamp-counts.sh', 'src/skills/setup/SKILL.md', 'README.md', 'docs/templates/README.md']) {
    if (files.includes(rel)) ok(`${rel} is scanned`);
    else bad(`${rel} is not scanned`);
  }
  const stubs = files.filter((f) => f.startsWith('docs/stubs/'));
  if (stubs.length > 0) ok(`[F2] docs/stubs/ is scanned (${stubs.length} files)`);
  else bad('[F2] docs/stubs/ is not scanned');
  const svgs = files.filter((f) => f.endsWith('.svg'));
  if (svgs.length > 0) ok(`[F2] SVG files are scanned (${svgs.length})`);
  else bad('[F2] no SVG file is scanned');
}

// ── E. docs.yml runs the gate on every PR [F3] ───────────────────────────────
{
  const wf = readFileSync(join(ROOT, '.github/workflows/docs.yml'), 'utf8');
  // Job blocks: two-space-indented keys under `jobs:`.
  const jobs = {};
  const body = wf.slice(wf.indexOf('\njobs:\n'));
  for (const m of body.matchAll(/\n {2}([\w-]+):\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/g)) jobs[m[1]] = m[2];
  const runsGate = Object.entries(jobs).filter(([, b]) => /run:\s*node scripts\/check-docs-facts\.mjs/.test(b));
  const unfiltered = runsGate.filter(([, b]) => !/^ {4}needs:/m.test(b) && !/^ {4}if:/m.test(b));
  if (unfiltered.length > 0) ok(`[F3] job ${unfiltered[0][0]} runs check-docs-facts with no needs and no if (every PR)`);
  else bad('[F3] every job that runs check-docs-facts is gated on the docs path filter', runsGate.map(([n]) => n).join(', '));
  const pr = wf.match(/\n {2}pull_request:\n((?: {4}.*\n)*)/);
  if (pr && !/paths/.test(pr[1])) ok('[F3] pull_request has no path filter');
  else bad('[F3] pull_request is path-filtered');
  const build = jobs.build ?? '';
  const name = unfiltered[0]?.[0];
  const needs = build.match(/^ {4}needs:\s*\[([^\]]*)\]/m)?.[1].split(',').map((s) => s.trim()) ?? [];
  if (name && needs.includes(name)) ok(`[F3] the required build job needs ${name}`);
  else bad(`[F3] the build job does not need the unfiltered gate job (needs: ${needs.join(', ')})`);
  const gateStep = build.slice(build.indexOf('id: gate'));
  const catalogCheck = name ? gateStep.indexOf(`needs.${name}.result`) : -1;
  const earlyExit = gateStep.indexOf('DOCS_CHANGED" != true');
  const failsFirst = catalogCheck >= 0 && earlyExit >= 0 && gateStep.indexOf('exit 1', gateStep.indexOf('_RESULT" != success')) < earlyExit;
  if (failsFirst) ok('[F3] the build gate fails on the catalog result before the docs-unchanged early exit');
  else bad('[F3] the build gate does not fail on the catalog result before the docs-unchanged early exit');
}

// [Q1] the two patterns CodeQL flagged: `--!>` also ends an HTML comment, so words after it are
// not part of the reason; removing one inline tag must not leave another behind.
for (const end of ['-->', '--!>']) {
  const line = `<!-- docs-facts-ignore: dated ${end} words after the comment`;
  if (lib.ignoreReason(line) === 'dated' && !lib.hasIgnoreReason(line)) ok(`[Q1] a reason stops at ${end}`);
  else bad(`[Q1] a reason reads past ${end}`, lib.ignoreReason(line));
}
for (const line of ['<b>999</b> agents', '<<b>b>999</<b>b> agents']) {
  if (lib.plainText(line) === '999 agents') ok(`[Q1] no inline tag is left in ${line}`);
  else bad(`[Q1] an inline tag is left in ${line}`, lib.plainText(line));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
