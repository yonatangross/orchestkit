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

  const expect = (label, text, wantRc) => {
    writeFileSync(page, text);
    const r = spawnSync('node', [join(SCRATCH, 'scripts/check-docs-facts.mjs')], { encoding: 'utf8' });
    if (r.status === wantRc) {
      console.log(`PASS: ${label} (rc ${r.status})`);
    } else {
      console.error(`FAIL: ${label}: rc ${r.status}, want ${wantRc}\n${r.stdout}${r.stderr}`);
      failed++;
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
} finally {
  rmSync(SCRATCH, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
