#!/usr/bin/env node
/**
 * The docs facts gate: governed pages state no count by hand.
 *
 * History: #5535 tried to recognise WRONG counts in prose (model split, "N of M agents grant
 * context7"). It needed six review rounds and #5558 found three more shapes. The gate now bans
 * the literal instead (scripts/lib/count-literals.mjs) and pages render facts
 * (scripts/lib/site-facts.js). This file pins:
 *   A. the detector, table-driven: the three #5558 shapes, the six reviewer classes from
 *      #5535, hostile look-alikes that must NOT count, and the ignore marker;
 *   B. the gate end to end on a scratch copy of the tree (--root): a positive control that the
 *      copy passes, the revert test (a hand-typed number put back on a wired page fails), the
 *      ratchet, a bare marker, a missing governed file, a README marker, a stale generated
 *      copy, and a hooks.json description that disagrees with bin/count-hooks.sh;
 *   C. every <Count /> on a governed page would fail if its number were typed back.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { literalsInText } from '../../scripts/lib/count-literals.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failed = 0;
let passed = 0;
const ok = (label) => { passed++; console.log(`PASS: ${label}`); };
const bad = (label, detail = '') => { failed++; console.error(`FAIL: ${label}${detail ? `\n${detail}` : ''}`); };

// ── A. Detector ──────────────────────────────────────────────────────────────
// [label, text, want] where want is the number of literals, or 'marker' for a bare marker.
const CASES = [
  // #5558 case 1: slash fractions, both spacings, and the pronoun form.
  ['5558 slash fraction with spaces', '31 / 36 agents grant context7.', 2],
  ['5558 slash fraction, no spaces', 'Context7 is a prerequisite, and 30/36 agents grant it.', 2],
  // #5558 case 2: a row keyed to another server is still a count on a governed page.
  ['5558 row keyed to another server', '| Tavily | 2 of 36 agents use only Tavily (no context7) |', 2],
  // #5558 case 3: wrapping moves the count away from its noun; the result must not change.
  ['5558 wrapped list item, numerator before the break', '- Context7 is a prerequisite: 31 of\n  36 agents grant it.', 2],
  ['5558 wrapped, number alone at line end', 'The plugin grants context7 to 31\nagents in their frontmatter.', 1],
  ['5558 wrapped, noun before the break', 'Agents granting context7:\n31 today.', 1],
  // #5535 reviewer classes.
  ['5535 bold total', 'That is **31 of 36 agents** whose behaviour changes.', 2],
  ['5535 bold number only', '| **Total** | **162** hooks |', 1],
  ['5535 possessive denominator', "31 of OrchestKit's 36 agents grant `mcp__context7__*`.", 2],
  ['5535 second unrelated fraction on the line', '31 of 36 agents grant context7. Separately, 2 of 36 agents run this audit.', 4],
  ['5535 model split, bold count', '- **23 agents** use `sonnet`', 1],
  ['5535 model split, tier after the count', '6 opus agents review code.', 1],
  ['5535 tier before the count', 'Agents on Sonnet: 23.', 1],
  ['5535 hostile look-alike: hyphenated', 'A 36-agent roster.', 1],
  ['5535 hostile look-alike: nbsp entity', '36&nbsp;agents ship today.', 1],
  ['5535 hostile look-alike: heading', '## The 36 Agents by Category', 1],
  ['5535 hostile look-alike: frontmatter title', 'title: "162 Hooks: What Fires When"', 1],
  ['5535 entries', 'Entries registered: 21.', 1],
  // Not counts: versions, refs, units, code, dates, positions, paths.
  ['not a count: model version', 'Opus 4.6, Sonnet 5 and Haiku 4.5 agents', 0],
  ['not a count: version floor', 'MCPSearch requires Sonnet 4+ or Opus 4+; Haiku agents cannot use it.', 0],
  ['not a count: issue ref', 'Agent hooks were removed in #3461.', 0],
  ['not a count: identifier', 'skills only, GH-4146', 0],
  ['not a count: unit', 'A hook adds 50 ms; the skill bundle is 52 KB.', 0],
  ['not a count: inline code digits', 'Run `claude --from-pr 123` and this hook enriches it.', 0],
  ['not a count: sample status line', '| `✗ Hooks: 0 active` | Hook compilation failed |', 0],
  ['not a count: code fence', '```\nHooks: 162 registered\n36 agents\n```', 0],
  ['not a count: list position', '1. Check which hook blocked', 0],
  ['not a count: adjective compound', '| `web-research-workflow` | Skill | 3-tier decision tree |', 0],
  ['not a count: path', 'Edit src/hooks/ 2 times? No: hooks.json 3 lines.', 0],
  ['not a count: date', 'On 2026-12-04 the hooks were recounted.', 0],
  ['not a count: stamped marker', '<!--ork:mcpGrant.context7-->31<!--/ork--> agents grant it', 0],
  ['not a count: rendered component', '<Count k="mcpGrant.context7" /> of <Count k="agents" /> agents', 0],
  ['not a count: paragraph break', '31 is the answer.\n\nAgents come next.', 0],
  ['not a count: next list item', '- 31 is the answer\n- agents come next', 0],
  // Ignore marker.
  ['ignore marker with a reason', '76 of 107 skills (measured on Devin CLI) <!-- docs-facts-ignore: dated measurement -->', 0],
  ['ignore marker in MDX', '| 36 wrappers {/* docs-facts-ignore: Cursor export count */} | agents |', 0],
  ['bare ignore marker is reported', '36 agents docs-facts-ignore', 'marker'],
];
for (const [label, text, want] of CASES) {
  const found = literalsInText(text);
  if (want === 'marker') {
    if (found.some((l) => l.kind === 'bare-marker')) ok(label);
    else bad(label, JSON.stringify(found));
    continue;
  }
  const n = found.filter((l) => l.kind === 'literal').length;
  if (n === want) ok(`${label} (${n})`);
  else bad(`${label}: want ${want}, got ${n}`, JSON.stringify(found));
}

// ── B. The gate on a scratch copy of the tree ────────────────────────────────
const SCRATCH = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ork-docs-facts-'));
const GATE = join(ROOT, 'scripts/check-docs-facts.mjs');
const COPY = [
  'bin/count-hooks.sh', 'src/agents', 'src/skills', 'src/hooks/hooks.json', 'manifests/ork.json',
  'shared/cc-support.json', 'package.json', 'plugins/ork/hooks/hooks.json',
  'docs/site/content/docs', 'docs/site/lib/generated/site-facts.ts', 'README.md',
  'configs/docs-facts-baseline.json', '.claude-plugin/marketplace.json',
];
const at = (rel) => join(SCRATCH, rel);
const edit = (rel, fn) => writeFileSync(at(rel), fn(readFileSync(at(rel), 'utf8')));
const gate = (args = []) => spawnSync('node', [GATE, '--root', SCRATCH, ...args], { encoding: 'utf8' });
function fresh() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const rel of COPY) {
    mkdirSync(dirname(at(rel)), { recursive: true });
    cpSync(join(ROOT, rel), at(rel), { recursive: true });
  }
}
function expectGate(label, wantRc, mustSay) {
  const r = gate();
  const out = `${r.stdout}${r.stderr}`;
  if (r.status === wantRc && (!mustSay || out.includes(mustSay))) ok(`${label} (rc ${r.status})`);
  else bad(`${label}: rc ${r.status}, want ${wantRc}${mustSay ? ` and output naming "${mustSay}"` : ''}`, out);
}

const OVERVIEW = 'docs/site/content/docs/agents/overview.mdx';
const siteFacts = createRequire(import.meta.url)(join(ROOT, 'scripts/lib/site-facts.js'));
const flatNow = siteFacts.flatFacts(siteFacts.computeFacts(ROOT));
const MATRIX = 'src/skills/doctor/references/mcp-version-matrix.md';
try {
  fresh();
  expectGate('positive control: the unmodified copy passes', 0, 'check-docs-facts: OK');

  // Revert test: put one hand-typed (and wrong) number back on a wired page.
  edit(OVERVIEW, (t) => t.replace('<Count k="agents.byModel.sonnet" />', '10'));
  expectGate('revert test: a hand-typed model count on agents/overview fails', 1, `${OVERVIEW}:`);
  // The same number, but right, still fails: the page may not type it at all.
  fresh();
  edit(OVERVIEW, (t) => t.replace('<Count k="agents.byModel.sonnet" />', '23'));
  expectGate('revert test: a CORRECT hand-typed count still fails on a governed page', 1, 'hand-typed count "Sonnet: 23"');

  // A Count with a typo'd key renders blank; the gate must name it.
  fresh();
  edit(OVERVIEW, (t) => t.replace('<Count k="agents.byModel.sonnet" />', '<Count k="agents.byModel.sonet" />'));
  expectGate('a <Count> key that names no fact fails', 1, 'names no fact');

  // A claim in a skill reference file (the source of a generated reference page).
  fresh();
  edit(MATRIX, (t) => t.replace('Most agents (live count', '31 of 36 agents (live count'));
  expectGate('skill reference source with a count fails', 1, `${MATRIX}:`);

  // Ignore marker: with a reason passes, without one fails.
  fresh();
  edit(OVERVIEW, (t) => `${t}\nThe 2026 roster had 36 agents. {/* docs-facts-ignore: historical, the 2026 roster */}\n`);
  expectGate('ignore marker with a reason passes', 0);
  fresh();
  edit(OVERVIEW, (t) => `${t}\nThe 2026 roster had 36 agents. {/* docs-facts-ignore */}\n`);
  expectGate('bare ignore marker fails', 1, 'needs a reason');

  // Ratchet on an unwired page: one more literal fails, one fewer asks to lower the baseline.
  fresh();
  const baseline = JSON.parse(readFileSync(at('configs/docs-facts-baseline.json'), 'utf8'));
  const unwired = Object.keys(baseline)[0];
  edit(unwired, (t) => `${t}\nThere are 99 hooks here.\n`);
  expectGate('ratchet: a new literal on an unwired page fails', 1, `${unwired}:`);
  fresh();
  edit('configs/docs-facts-baseline.json', (t) => t.replace(`"${unwired}": ${baseline[unwired]}`, `"${unwired}": ${baseline[unwired] + 1}`));
  expectGate('ratchet: a baseline above the real count fails', 1, 'Lower it');

  // Missing governed file: the gate must not report a clean scan of nothing.
  fresh();
  rmSync(at(MATRIX));
  expectGate('a missing governed file fails', 1, 'governed file is missing');

  // README marker holding the wrong value.
  fresh();
  edit('README.md', (t) => t.replace(/<!--ork:mcpGrant\.context7-->\d+<!--\/ork-->/, '<!--ork:mcpGrant.context7-->22<!--/ork-->'));
  expectGate('README marker with a stale value fails', 1, 'marker "mcpGrant.context7" says 22');

  // The README What's New block is written from CHANGELOG.md (scripts/stamp-whats-new.mjs):
  // its counts are release history, so the gate skips it. Paired: the same line fails outside
  // the block and passes inside it. The exemption is narrow: README only, one whole-line
  // unfenced opener, the next whole-line closer, nothing marker-like between; anything else
  // is ambiguous and the whole file is scanned.
  const WN = '<!--ork:whats-new-->';
  const HISTORY = '- **skills:** cut the catalog to 35 skills (merge 9, remove 7)';
  const LIVE = 'OrchestKit ships 999 skills today.';
  const FLOOR = 'Requires Claude Code 2.1.1 or later.';
  const inBlock = (line) => (t) => t.replace(WN, `${WN}\n${line}`);
  fresh();
  edit('README.md', (t) => `${t}\n${HISTORY}\n`);
  expectGate('whats-new: a changelog count outside the block fails', 1, 'hand-typed count "35 skills"');
  fresh();
  edit('README.md', inBlock(HISTORY));
  expectGate('whats-new: the same count inside the block passes', 0, 'check-docs-facts: OK');
  fresh();
  edit('README.md', (t) => `${t}\n${FLOOR}\n`);
  expectGate('whats-new: a stale CC floor outside the block fails', 1, 'supported floor');
  fresh();
  edit('README.md', inBlock(FLOOR));
  expectGate('whats-new: the same floor line inside the block passes (prose scan exempt too)', 0, 'check-docs-facts: OK');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, '')}\n${WN}\n${HISTORY}\n`);
  expectGate('whats-new: an unclosed block at EOF is scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, `\`\`\`\n${WN}\n\`\`\`\n\n${WN}`)}\n${LIVE}\n`);
  expectGate('whats-new: a fenced opener before the real block cannot hide a live count', 1, '999 skills');
  fresh();
  edit('README.md', (t) => inBlock(`${WN}\n${HISTORY}`)(t));
  expectGate('whats-new: a nested opener makes the block ambiguous and scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  edit('README.md', (t) => `${inBlock(HISTORY)(t.replace(/(<!--ork:whats-new-->[\s\S]*?)\n<!--\/ork-->\n/, '$1\n'))}\nWe ship <!--ork:skills-->${flatNow['skills.total']}<!--/ork--> skills.\n`);
  expectGate('whats-new: an unclosed opener followed by stamped counts is scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  edit('README.md', (t) => inBlock(HISTORY)(t).replace(WN, `${WN} notes`));
  expectGate('whats-new: an opener that is not a whole line is scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  edit('README.md', inBlock(`\`\`\`\nexample\n\`\`\`\n${HISTORY}`));
  expectGate('whats-new: a fence inside the block makes it ambiguous and scanned', 1, 'hand-typed count "35 skills"');
  // A fence closes only on the same character, at least as long, with nothing after it
  // (CommonMark). A backtick line shown inside a tilde example must not end the example.
  fresh();
  edit('README.md', (t) => inBlock(HISTORY)(t).replace(WN, `~~~markdown\n\`\`\`bash\n~~~\n\n${WN}`));
  expectGate('whats-new: a backtick line inside a tilde example above the block still exempts it', 0, 'check-docs-facts: OK');
  fresh();
  edit('README.md', (t) => inBlock(HISTORY)(t).replace(WN, `\`\`\`\`\n\`\`\`\n\n${WN}`));
  expectGate('whats-new: an opener inside a longer, still-open fence is not the block', 1, 'hand-typed count "35 skills"');
  fresh();
  edit(OVERVIEW, (t) => `${t}\n${WN}\n${LIVE}\n<!--/ork-->\n`);
  expectGate('whats-new: the markers exempt nothing on an MDX page', 1, `${OVERVIEW}:`);
  fresh();
  edit(OVERVIEW, (t) => `${t}\n${WN}\n${FLOOR}\n<!--/ork-->\n`);
  expectGate('whats-new: a stale floor between markers on an MDX page fails', 1, 'supported floor');

  // Stale generated copy.
  fresh();
  edit('docs/site/lib/generated/site-facts.ts', (t) => t.replace(/"agents\.total": \d+/, '"agents.total": 99'));
  expectGate('stale generated site-facts.ts fails', 1, 'site-facts.ts is stale');

  // The hook total has one definition: a hooks.json description that disagrees fails.
  fresh();
  edit('src/hooks/hooks.json', (t) => t.replace(/(\d+) total hooks/, (_, n) => `${Number(n) + 1} total hooks`));
  expectGate('hooks.json description disagreeing with bin/count-hooks.sh fails', 1, 'bin/count-hooks.sh says');

  // A surviving prose pattern: the CC floor on an unwired page.
  fresh();
  edit(unwired, (t) => `${t}\nRequires Claude Code 2.1.1 or later.\n`);
  expectGate('a stale CC floor claim fails', 1, 'supported floor');

  // The agent memory matrix (#3132): rows and the tally are checked against each agent's
  // `memory:` line in src/agents (the scratch copy carries the real roster and page).
  const MEM = 'docs/site/content/docs/agents/memory-scopes.mdx';
  fresh();
  expectGate('memory matrix: the unmodified page passes (control)', 0, 'check-docs-facts: OK');
  fresh();
  edit(MEM, (t) => t.replace(/^(\| `ci-cd-engineer` \| )`project`/m, '$1`local`'));
  expectGate('memory matrix: a wrong scope for a row fails', 1, 'lists ci-cd-engineer as local');
  fresh();
  edit(MEM, (t) => t.replace(/^\| `ci-cd-engineer` \|.*\n/m, ''));
  expectGate('memory matrix: a missing agent row fails', 1, 'has no row for agent ci-cd-engineer');
  fresh();
  edit(MEM, (t) => t.replace(/^(\| `ci-cd-engineer` \|.*\n)/m, '$1| `ghost-agent` | `project` |\n'));
  expectGate('memory matrix: a row for a non-agent fails', 1, 'row for ghost-agent');
  fresh();
  edit(MEM, (t) => t.replace(/The split is \*\*[^*]+\*\*/, 'The split is **1 project**'));
  expectGate('memory matrix: a wrong tally fails', 1, 'does not state the real scope split');
} finally {
  rmSync(SCRATCH, { recursive: true, force: true });
}

// ── C. Every rendered count on a governed page is guarded ─────────────────────
// Replace each <Count k="..." /> with the number it renders and require the detector to flag
// that line. A slot that stays silent could be typed back by hand and pass: reword the
// sentence so a count word sits next to the number.
{
  const require = createRequire(import.meta.url);
  const { computeFacts, flatFacts } = require(join(ROOT, 'scripts/lib/site-facts.js'));
  const flat = flatFacts(computeFacts(ROOT));
  const gateSrc = readFileSync(GATE, 'utf8');
  const governedMdx = [...gateSrc.matchAll(/`\$\{DOCS_REL\}\/([^`]+\.mdx)`/g)].map((m) => `docs/site/content/docs/${m[1]}`);
  let slots = 0;
  const silent = [];
  for (const rel of governedMdx) {
    const text = readFileSync(join(ROOT, rel), 'utf8');
    for (const m of text.matchAll(/<Count k="([^"]+)" \/>/g)) {
      slots++;
      const reverted = text.slice(0, m.index) + String(flat[m[1]]) + text.slice(m.index + m[0].length);
      const line = text.slice(0, m.index).split('\n').length;
      if (!literalsInText(reverted).some((l) => l.kind === 'literal' && l.line === line)) silent.push(`${rel}:${line} k=${m[1]}`);
    }
  }
  if (governedMdx.length < 9 || slots === 0) bad(`slot revert: read ${governedMdx.length} governed pages and ${slots} slots; the GOVERNED list was not parsed`);
  else if (silent.length) bad(`slot revert: ${silent.length} of ${slots} Count slots would pass if typed back`, silent.join('\n'));
  else ok(`slot revert: all ${slots} Count slots on ${governedMdx.length} governed pages fail when typed back`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
