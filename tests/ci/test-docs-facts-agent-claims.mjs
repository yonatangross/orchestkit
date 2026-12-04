#!/usr/bin/env node
/**
 * scripts/check-docs-facts.mjs fails when a hand-written page states an agent
 * model split or a context7 agent count that disagrees with src/agents
 * frontmatter, and passes once the page matches.
 *
 * Why: agents/overview.mdx said "6 opus, 10 sonnet, 7 haiku, 13 inherit" while
 * the frontmatter says 6 / 23 / 3 / 4, and five pages said "22 of 36 agents
 * grant context7" while the real count is 31. The gate only checked the
 * skills/agents/hooks totals, so both stayed green. This test copies the
 * script into a scratch tree with three agents (opus + context7, sonnet +
 * context7, sonnet without), so the truth is known here.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ork-docs-facts-'));
let failed = 0;

try {
  for (const d of ['scripts', 'shared', 'src/agents', 'src/skills/demo', 'src/hooks', 'docs/site/content/docs/agents', 'src/skills/mcp-patterns/references']) {
    mkdirSync(join(SCRATCH, d), { recursive: true });
  }
  copyFileSync(join(ROOT, 'scripts/check-docs-facts.mjs'), join(SCRATCH, 'scripts/check-docs-facts.mjs'));
  writeFileSync(join(SCRATCH, 'shared/cc-support.json'), '{"supported_floor":"2.1.328"}');
  writeFileSync(join(SCRATCH, 'src/skills/demo/SKILL.md'), '# demo\n');
  writeFileSync(join(SCRATCH, 'src/hooks/hooks.json'), '{"description":"3 = 3 total hooks"}');
  const agent = (n, model, tool) =>
    writeFileSync(join(SCRATCH, `src/agents/${n}.md`), `---\nname: ${n}\nmodel: ${model}\ntools: [${tool}]\n---\nbody\n`);
  agent('a', 'opus', 'mcp__context7__query-docs');
  agent('b', 'sonnet', 'mcp__context7__query-docs');
  agent('c', 'sonnet', 'Read');
  const page = join(SCRATCH, 'docs/site/content/docs/agents/page.mdx');

  const run = (label, wantRc) => {
    const r = spawnSync('node', [join(SCRATCH, 'scripts/check-docs-facts.mjs')], { encoding: 'utf8' });
    if (r.status === wantRc) {
      console.log(`PASS: ${label} (rc ${r.status})`);
    } else {
      console.error(`FAIL: ${label}: rc ${r.status}, want ${wantRc}\n${r.stdout}${r.stderr}`);
      failed++;
    }
    return r;
  };
  const expect = (label, text, wantRc) => {
    writeFileSync(page, text);
    return run(label, wantRc);
  };
  // Same, but for a file at another real relative path (the canonical source of
  // the claim, README.md). The file is removed afterwards so cases stay independent.
  const expectAt = (rel, label, text, wantRc) => {
    const file = join(SCRATCH, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    writeFileSync(page, 'nothing to see.\n');
    try {
      return run(label, wantRc);
    } finally {
      rmSync(file);
    }
  };

  // Old wording from overview.mdx and writing-agents.mdx.
  expect('old model split text fails',
    '- **`opus`**: 6 agents use Opus.\n- **`sonnet`**: 10 agents use Sonnet.\n- **`inherit`**: 13 agents inherit.\n', 1);
  // Old wording from mcp-servers.mdx and claude-code.mdx.
  expect('old context7 count fails', '22 of the 3 agents grant `mcp__context7__*` in their frontmatter.\n', 1);
  expect('old "agents that grant it" wording fails', 'The 22 agents that grant it answer from training data when context7 is absent.\n', 1);
  // A line that does not name context7 is not a context7 claim. 3 != 2, so the
  // pre-fix pattern failed this true sentence.
  expect('non-context7 "agents grant" sentence passes', '3 agents grant only Tavily tools.\n', 0);
  // Bold "**N of M agents**" form from mcp-servers.mdx.
  expect('wrong bold context7 total fails', 'That is **1 of 3 agents** whose behaviour changes when context7 is absent.\n', 1);
  expect('correct bold context7 total passes', 'That is **2 of 3 agents** whose behaviour changes when context7 is absent.\n', 0);
  // The denominator is checked too, not just the numerator.
  expect('wrong bold context7 denominator fails', 'That is **2 of 999 agents** whose behaviour changes when context7 is absent.\n', 1);
  expect('wrong plain context7 denominator fails', '2 of the 999 agents grant `mcp__context7__*` in their frontmatter.\n', 1);
  expect('Count-component denominator passes', '2 of the <Count k="agents" /> agents grant `mcp__context7__*` in their frontmatter.\n', 0);
  // Possessive denominator ("OrchestKit's N"): the trailing number is checked.
  expect('wrong possessive context7 denominator fails', "2 of OrchestKit's 999 agents grant `mcp__context7__*` in their frontmatter.\n", 1);
  expect('correct possessive context7 denominator passes', "2 of OrchestKit's 3 agents grant `mcp__context7__*` in their frontmatter.\n", 0);
  expect('Count-component after possessive passes', "2 of OrchestKit's <Count k=\"agents\" /> agents grant `mcp__context7__*`.\n", 0);
  // Table-cell form, no "grant" verb and no bold (src/skills mcp-version-matrix).
  expect('wrong table-cell context7 count fails', '| **context7** | `@upstash/context7-mcp` | 22 of 3 agents, plus chain-patterns |\n', 1);
  expect('wrong table-cell context7 numerator fails', '| **context7** | `@upstash/context7-mcp` | 1 of 3 agents, plus chain-patterns |\n', 1);
  expect('correct table-cell context7 count passes', '| **context7** | `@upstash/context7-mcp` | 2 of 3 agents, plus chain-patterns |\n', 0);
  expect('"N of M agents" without context7 passes', '1 of 3 agents use the sonnet tier today.\n', 0);
  // Canonical skill reference source (generated pages stay excluded). Real
  // relative path shape: the published matrix row that once said "22 of 36".
  const matrix = join(SCRATCH, 'src/skills/mcp-patterns/references/mcp-version-matrix.md');
  const row = (n) => `| **context7** | \`@upstash/context7-mcp\` | 4.0.2 | ${n} agents, plus chain-patterns |\n`;
  const expectMatrix = (label, text, wantRc) => {
    writeFileSync(matrix, text);
    writeFileSync(page, 'clean\n');
    const r = spawnSync('node', [join(SCRATCH, 'scripts/check-docs-facts.mjs')], { encoding: 'utf8' });
    if (r.status === wantRc) console.log(`PASS: ${label} (rc ${r.status})`);
    else { console.error(`FAIL: ${label}: rc ${r.status}, want ${wantRc}\n${r.stdout}${r.stderr}`); failed++; }
  };
  expectMatrix('mcp-version-matrix.md wrong context7 denominator (999) fails', row('2 of 999'), 1);
  expectMatrix('mcp-version-matrix.md wrong context7 numerator fails', row('1 of 3'), 1);
  expectMatrix('mcp-version-matrix.md correct context7 count passes', row('2 of 3'), 0);
  expectMatrix('skill reference: only the context7 check applies',
    '5 skills, 99 agents, 9 hooks; 6 agents use `opus`; >= 2.1.1\n', 0);
  rmSync(matrix);
  // Corrected text.
  expect('correct model split passes', '- **`opus`**: 1 agents use Opus.\n- **2 agents** use `sonnet`.\n- 0 agents inherit.\n', 0);
  expect('correct context7 count passes', '2 of the 3 agents grant `mcp__context7__*` in their frontmatter.\n', 0);
  // Escape hatch.
  expect('docs-facts-ignore skips the line', '22 of the 3 agents grant context7 docs-facts-ignore\n', 0);

  // ── Scope: a fraction is the context7 count only in the sentence naming context7.
  // Scratch truth is 2 of 3 agents grant context7.
  expect('mixed-subject line, other fraction is a different subject, passes',
    '2 of 3 agents grant context7. Separately, 1 of 3 agents run this audit.\n', 0);
  expect('mixed-subject line, wrong context7 fraction first, fails',
    '1 of 3 agents grant context7. Separately, 2 of 3 agents run this audit.\n', 1);
  expect('mixed-subject line, wrong context7 fraction last, fails',
    '1 of 3 agents run this audit. Separately, 1 of 3 agents grant context7.\n', 1);
  expect('semicolon splits subjects, passes', 'context7 is optional; 1 of 3 agents run this audit.\n', 0);
  expect('comma-and splits subjects, passes', '2 of 3 agents grant context7, and 1 of 3 agents run this audit.\n', 0);
  expect('comma-and, wrong context7 fraction last, fails',
    '1 of 3 agents run this audit, and 1 of 3 agents grant context7.\n', 1);
  expect('verb-less wrong fraction in the same clause as context7 fails',
    'context7 reaches 1 of 3 agents today.\n', 1);
  expect('context7 sentence, grant claim after ", and" still checked',
    'context7 is a prerequisite, and 1 of 3 agents grant it.\n', 1);
  expect('abbreviation does not end the sentence, wrong fraction fails',
    'context7 is used by agents (e.g. 1 of 3 agents here).\n', 1);
  expect('slash form wrong fails', '1/3 agents grant context7.\n', 1);
  expect('slash form right passes', '2/3 agents grant context7.\n', 0);
  expect('"out of" wrong fails', '1 out of 3 agents grant context7.\n', 1);
  expect('"out of" right passes', '2 out of 3 agents grant context7.\n', 0);
  // Paragraphs: a claim wrapped over lines is one sentence, a blank line or a
  // list item is not.
  expect('wrapped claim, wrong numerator, fails', '1 of\n3 agents grant\n`mcp__context7__*` in their frontmatter.\n', 1);
  expect('wrapped claim, wrong denominator, fails', '2 of 999\nagents grant context7 here.\n', 1);
  expect('wrapped claim, right, passes', '2 of 3\nagents grant `mcp__context7__*`\nin their frontmatter.\n', 0);
  expect('context7 in another paragraph is not this fraction', 'context7 is a prerequisite.\n\n1 of 3 agents run this audit.\n', 0);
  expect('context7 in another list item is not this fraction', '- context7 is a prerequisite\n- 1 of 3 agents run this audit\n', 0);
  // Tables: only a row whose FIRST cell names context7 is a context7 row.
  expect('table row keyed to another server passes', '| **tavily** | `tavily-mcp` | 1 of 3 agents, plus chain-patterns |\n', 0);
  expect('table row keyed to another server, context7 in a later cell, passes',
    '| **tavily** | fallback when context7 is down | 1 of 3 agents |\n', 0);
  expect('table row keyed to context7, wrong fails', '| **context7** | docs | 1 of 3 agents | Active |\n', 1);
  expect('table row keyed to context7, wrong denominator in a late cell, fails',
    '| **context7** | docs | n/a | 2 of 999 agents | Active |\n', 1);
  expect('table row keyed to context7, right passes', '| **context7** | docs | 2 of 3 agents | Active |\n', 0);
  expect('table row with prose claim in a context7 row fails', '| context7 | Prerequisite: 1 of 3 agents grant its tools | Cloud |\n', 1);

  // ── Inputs: the canonical source of the claim is read, not only the docs pages.
  const MATRIX = 'src/skills/mcp-patterns/references/mcp-version-matrix.md';
  const matrixRow = (claim) =>
    `| MCP server | Package |\n|---|---|\n| **context7** | \`@upstash/context7-mcp\` | ${claim} agents, plus chain-patterns | Active |\n`;
  expectAt(MATRIX, 'matrix source, wrong denominator, fails', matrixRow('2 of 999'), 1);
  expectAt(MATRIX, 'matrix source, wrong numerator, fails', matrixRow('1 of 3'), 1);
  expectAt(MATRIX, 'matrix source, right, passes', matrixRow('2 of 3'), 0);
  const r = expectAt(MATRIX, 'matrix source error names the file and line', matrixRow('2 of 999'), 1);
  if (!r.stderr.includes(`${MATRIX}:3 `)) {
    console.error(`FAIL: error should name ${MATRIX}:3\n${r.stderr}`);
    failed++;
  }
  expectAt(MATRIX, 'matrix source, row keyed to another server, passes',
    '| **tavily** | `tavily-mcp` | 1 of 3 agents |\n', 0);
  expectAt('src/skills/configure/references/mcp-config.md', 'other hand-written skill file, wrong count, fails',
    'context7 is the one prerequisite here. 1 of 3 agents grant `mcp__context7__*`; with it absent they fall back.\n', 1);
  expectAt('src/skills/demo/SKILL.md', 'SKILL.md, wrong count, fails', '# demo\n\n1 of 3 agents grant context7.\n', 1);
  expectAt('src/skills/demo/SKILL.md', 'SKILL.md, no context7, passes', '# demo\n\n1 of 3 agents run this audit.\n', 0);
  // README.md is not an agent file, so writing and removing it leaves the agent count alone.
  expectAt('src/agents/README.md', 'src/agents prose, wrong count, fails', '# Agents\n\n1 of 3 agents grant context7.\n', 1);
  expectAt('src/skills/demo/references/escape.md', 'source file escape hatch passes',
    '1 of 3 agents grant context7. docs-facts-ignore\n', 0);
  expectAt('README.md', 'README wrong count fails', '| Context7 | docs | **Prerequisite** (1 of 3 agents grant its tools) |\n', 1);
  expectAt('README.md', 'README right count passes', '| Context7 | docs | **Prerequisite** (2 of 3 agents grant its tools) |\n', 0);
  // The generated reference pages are read for this claim too (hand edit of a copy).
  expectAt('docs/site/content/docs/reference/skills/mcp-patterns.mdx', 'generated reference page, wrong denominator, fails',
    '| **context7** | docs | 2 of 999 agents | Active |\n', 1);
  expectAt('docs/site/content/docs/reference/skills/mcp-patterns.mdx', 'generated reference page, right, passes',
    '| **context7** | docs | 2 of 3 agents | Active |\n', 0);

  // ── The agent memory matrix (#3132): rows and the tally are checked against each
  // agent's `memory:` line. The three scratch agents carry no memory line ("unset").
  const MEM = 'docs/site/content/docs/agents/memory-scopes.mdx';
  const memPage = (rows, tally) =>
    `# Memory\n\nThe split is ${tally}.\n\n| Agent | Scope |\n|---|---|\n${rows.map(([n, s]) => `| \`${n}\` | \`${s}\` |`).join('\n')}\n`;
  const all = [['a', 'unset'], ['b', 'unset'], ['c', 'unset']];
  expectAt(MEM, 'memory matrix, right rows and tally, passes', memPage(all, '3 unset'), 0);
  expectAt(MEM, 'memory matrix, wrong scope for a row, fails', memPage([['a', 'project'], ['b', 'unset'], ['c', 'unset']], '3 unset'), 1);
  expectAt(MEM, 'memory matrix, missing agent row, fails', memPage(all.slice(0, 2), '3 unset'), 1);
  expectAt(MEM, 'memory matrix, row for a non-agent, fails', memPage([...all, ['ghost', 'project']], '3 unset'), 1);
  expectAt(MEM, 'memory matrix, wrong tally, fails', memPage(all, '2 project, 1 local'), 1);
} finally {
  rmSync(SCRATCH, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
