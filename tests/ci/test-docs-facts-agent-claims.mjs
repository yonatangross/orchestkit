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
 *      copy, and a hook total on a page (none ship since 13.0.0);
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
  ['not a count: path', 'Edit src/agents/ 2 times? No: hooks.json 3 lines.', 0],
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
  'src/agents', 'src/skills', 'src/rules', 'src/shared/rules', 'manifests/ork.json',
  'shared/cc-support.json', 'package.json',
  'plugins/ork/.cursor-plugin', 'docs/site/lib/host-installs.ts',
  'docs/site/components/setup-wizard.tsx', 'docs/site/lib/host-support.ts',
  'docs/site/content/docs', 'docs/site/lib/generated/site-facts.ts', 'README.md',
  'configs/docs-facts-baseline.json', '.claude-plugin/marketplace.json', 'CHANGELOG.md',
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

  const readme = readFileSync(at('README.md'), 'utf8');
  const rules = readme.match(/(\d+), plugin `rules` key/)[1];
  const starter = readme.match(/\| OpenCode \| (\d+) \|/)[1];
  for (const [label, value, claim] of [
    ['rules', rules, 'Cursor exports N rules under the plugin key'],
    ['OrchestKit rules', rules, 'OrchestKit ships N rules for Cursor.'],
    ['rules table', rules, '| Rules | repo convention | N, plugin `rules` key |'],
    ['wrappers', flatNow.commands, 'Cursor exports N wrappers'],
    ['wrappers table', flatNow.commands, '| Commands | Claude Code | N wrappers |'],
    ['starter heading', starter, 'Starter N from measured installs'],
    ['starter before parentheses', starter, 'A starter set of N (skills.sh).'],
    ['starter inside parentheses', starter, 'OpenCode (a starter set of N).'],
    ['starter prose', starter, 'For skills.sh, start with the N below'],
    ['OpenCode', starter, '| OpenCode | N | none | none | skills.sh |'],
  ]) {
    const writeClaim = (n) => writeFileSync(at('README.md'), readme + '\n' + claim.replace('N', String(n)) + '\n');
    writeClaim(value);
    expectGate(`README ${label} matches`, 0);
    writeClaim(Number(value) + 1);
    expectGate(`README ${label} drift`, 1, 'README.md:');
  }
  writeFileSync(at('README.md'), readme.replace(/ -s [\w-]+/, ''));
  expectGate('starter command loses a flag', 1, 'starter');
  writeFileSync(at('README.md'), readme);

  for (const line of [
    'CC 2.1.78 rules changed the matcher.',
    'Cursor 2.1.78 rules changed the matcher.',
    'OWASP covers 10 rules of thumb.',
    'Cursor docs: 5 rules of thumb for prompts.',
    'Devin loaded 14 rules on 2026-11-22. <!-- docs-facts-ignore: dated measurement -->',
    'Cursor loaded 99 wrappers. <!-- docs-facts-ignore: dated measurement -->',
    'A starter 2026 note.',
  ]) {
    writeFileSync(at('README.md'), readme + '\n' + line + '\n');
    expectGate(`unrelated or historical prose: ${line}`, 0);
  }
  // #5827 design pass: every count of a catalog noun is a claim unless the usage list or a
  // reasoned marker exempts it, so a bare "3 commands" is compared with the command total.
  writeFileSync(at('README.md'), readme + '\nStart with the 3 commands below.\n');
  expectGate('a bare small command count is a claim', 1, 'states "3 commands"');
  writeFileSync(at('README.md'), readme + '\nStart with the 3 commands below. <!-- docs-facts-ignore: three shell commands listed below -->\n');
  expectGate('the same line with a reasoned marker passes', 0);
  writeFileSync(at('README.md'), readme + '\nCursor had 99 wrappers. <!-- docs-facts-ignore -->\n');
  expectGate('bare Cursor exemption fails', 1, 'needs a reason');
  writeFileSync(at('README.md'), readme);

  const support = 'docs/site/lib/host-support.ts';
  const originalSupport = readFileSync(at(support), 'utf8');
  for (const n of [starter, '99']) {
    writeFileSync(at(support), `const gets = "Agent Skills through skills.sh (a starter set of ${n})";\n`);
    expectGate(`host support starter size ${n}`, n === starter ? 0 : 1, n === starter ? null : support);
  }
  writeFileSync(at(support), originalSupport);

  for (const rel of [
    'docs/site/content/docs/getting-started/hosts.mdx',
    'docs/site/content/docs/getting-started/codex.mdx',
    'docs/site/lib/host-installs.ts',
    'docs/site/components/setup-wizard.tsx',
  ]) {
    const original = readFileSync(at(rel), 'utf8');
    for (const match of original.matchAll(/(?:starter |start with )\d+/gi)) {
      const replace = (n) => writeFileSync(at(rel), original.slice(0, match.index)
        + match[0].replace(/\d+/, String(n)) + original.slice(match.index + match[0].length));
      replace(starter);
      expectGate(`${rel} starter at ${match.index} matches`, 0);
      replace(Number(starter) + 1);
      expectGate(`${rel} starter at ${match.index} drift`, 1, rel);
    }
    writeFileSync(at(rel), original);
  }
  writeFileSync(at('plugins/ork/.cursor-plugin/commands/extra-fixture.md'), 'fixture');
  expectGate('extra Cursor wrapper disagrees with commands', 1, 'Cursor exports');
  rmSync(at('plugins/ork/.cursor-plugin/commands/extra-fixture.md'));

  const picks = 'docs/site/content/docs/agents/choosing-an-agent.mdx';
  const pinned = readFileSync(at(picks), 'utf8');
  edit(picks, (t) => t.replace('5 Agents', `${flatNow.agents} Agents`));
  expectGate('a pin must match even when its replacement is a valid total', 1, 'unused pin');
  writeFileSync(at(picks), pinned);
  expectGate('the original scoped pin is accepted', 0);

  const page = 'docs/site/content/docs/catalog-test.mdx';
  edit('configs/docs-facts-baseline.json', (t) => JSON.stringify({ ...JSON.parse(t), [page]: 1 }));
  for (const noun of ['skills', 'agents']) {
    const total = flatNow[noun];
    writeFileSync(at(page), `We ship ${total} ${noun}.\n`);
    expectGate(`ratchet accepts current ${noun}`, 0);
    writeFileSync(at(page), `We ship ${total + 1} ${noun}.\n`);
    expectGate(`unchanged ratchet size catches stale ${noun}`, 1, page);
  }
  // The plugin ships no hooks, so any hook count is stale at an unchanged ratchet size.
  writeFileSync(at(page), 'We ship 1 hooks.\n');
  expectGate('unchanged ratchet size catches stale hooks', 1, page);
  fresh();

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

  // The README What's New block is written by scripts/stamp-whats-new.mjs from CHANGELOG.md:
  // its counts are release history. The gate exempts it only as the exact text the stamper
  // renders from the tree's CHANGELOG, found once. So a history line gets in the way a real one
  // does (a CHANGELOG release, then the real stamper), and every hand-made or forged region
  // between look-alike markers, on README or anywhere else, must be scanned.
  const WN = '<!--ork:whats-new-->';
  const BULLET = '**skills:** cut the catalog to 35 skills (merge 9, remove 7)';
  const HISTORY = `- ${BULLET}`;
  const LIVE = 'OrchestKit ships 999 skills today.';
  const FLOOR = 'Requires Claude Code 2.1.1 or later.';
  const STAMPER = join(ROOT, 'scripts/stamp-whats-new.mjs');
  const inBlock = (line) => (t) => t.replace(WN, `${WN}\n${line}`);
  // A new top release in the scratch CHANGELOG, stamped into the scratch README.
  function release(...bullets) {
    edit('CHANGELOG.md', (t) => t.replace(/^## \[/m, `## [99.0.0](https://example.invalid/v99) (2026-12-31)\n\n### Features\n\n${bullets.map((b) => `* ${b}`).join('\n')}\n\n## [`));
    const r = spawnSync('node', [STAMPER], { encoding: 'utf8', env: { ...process.env, WHATS_NEW_ROOT: SCRATCH } });
    const readme = readFileSync(at('README.md'), 'utf8');
    if (r.status !== 0 || !bullets.every((b) => readme.includes(`- ${b}`))) bad('whats-new: the stamper did not write the release into README', `${r.stdout}${r.stderr}`);
  }

  // Keep exactly one release so this number is the last generated bullet.
  fresh();
  edit('CHANGELOG.md', () => '## [placeholder]\n');
  release('Reached 987');
  edit('README.md', (t) => t.replace(/(<!--ork:whats-new-->[\s\S]*?<!--\/ork-->)/, '$1\nskills shipped.'));
  const stamped = readFileSync(at('README.md'), 'utf8');
  const boundary = '- Reached 987\n\n_See [CHANGELOG.md](CHANGELOG.md) for the full release history._\n<!--/ork-->\nskills shipped.';
  if (!stamped.includes(boundary)) bad('whats-new: footer must separate the last number from the noun', boundary);
  else ok('whats-new: footer separates the last number from the noun');
  const numberLine = stamped.slice(0, stamped.indexOf('- Reached 987')).split('\n').length;
  const crossing = literalsInText(stamped).filter((l) => l.kind === 'literal' && l.line === numberLine);
  if (crossing.length) bad('whats-new: detector crossed the closing marker', JSON.stringify(crossing));
  else ok('whats-new: detector stops before the outside noun');
  expectGate('whats-new: no count spans the generated footer', 0, 'check-docs-facts: OK');

  // Paired: history outside the block fails; the same line stamped from CHANGELOG passes.
  fresh();
  edit('README.md', (t) => `${t}\n${HISTORY}\n`);
  expectGate('whats-new: a changelog count outside the block fails', 1, 'hand-typed count "35 skills"');
  fresh();
  release(BULLET);
  expectGate('whats-new: the same count stamped from CHANGELOG passes', 0, 'check-docs-facts: OK');
  fresh();
  release('Cursor exported 99 wrappers and 99 rules. Starter 99 from measured installs.');
  expectGate('whats-new: stamped export and starter counts are history', 0);
  fresh();
  edit('README.md', (t) => `${t}\n${FLOOR}\n`);
  expectGate('whats-new: a stale CC floor outside the block fails', 1, 'supported floor');
  fresh();
  release(FLOOR);
  expectGate('whats-new: the same floor line stamped from CHANGELOG passes (prose scan exempt too)', 0, 'check-docs-facts: OK');

  // The block must be the generator's text, byte for byte, exactly once.
  fresh();
  release(BULLET);
  edit('README.md', (t) => t.replace('remove 7)', 'remove 8)'));
  expectGate('whats-new: a block one character off the generated text is scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  edit('README.md', inBlock(HISTORY));
  expectGate('whats-new: a line hand-added inside the markers is scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  release(BULLET);
  edit('README.md', (t) => `${t}\n${t.slice(t.indexOf(WN), t.indexOf('<!--/ork-->', t.indexOf(WN)) + 11)}\n`);
  expectGate('whats-new: the generated block appearing twice is scanned', 1, 'hand-typed count "35 skills"');
  fresh();
  release(BULLET);
  rmSync(at('CHANGELOG.md'));
  expectGate('whats-new: with no CHANGELOG.md nothing is exempt', 1, 'hand-typed count "35 skills"');

  // Forged markers exempt nothing (round 2 repros, with the real opener removed so the forgery
  // is the only one in the file), and neither do the round 1 shapes.
  fresh();
  edit('README.md', (t) => `${t.replace(WN, '')}\n    ${WN}\n${LIVE}\n${FLOOR}\n<!--/ork-->\n`);
  expectGate('whats-new: an opener indented four spaces hides no live count', 1, '999 skills');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, '')}\n    ${WN}\n${FLOOR}\n<!--/ork-->\n`);
  expectGate('whats-new: an opener indented four spaces hides no stale floor', 1, 'supported floor');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, '')}\n<!--\n${WN}\n-->\n${LIVE}\n<!--/ork-->\n`);
  expectGate('whats-new: an opener inside an HTML comment hides no live count', 1, '999 skills');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, '')}\n<!--\n${WN}\n-->\n${FLOOR}\n<!--/ork-->\n`);
  expectGate('whats-new: an opener inside an HTML comment hides no stale floor', 1, 'supported floor');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, `\`\`\`\n${WN}\n\`\`\`\n\n${WN}`)}\n${LIVE}\n`);
  expectGate('whats-new: a fenced opener before the real block hides no live count', 1, '999 skills');
  fresh();
  edit('README.md', (t) => `${t.replace(WN, '')}\n${WN}\n${HISTORY}\n`);
  expectGate('whats-new: an unclosed block at EOF is scanned', 1, 'hand-typed count "35 skills"');

  // No markdown parsing: fences near the real block change nothing (round 2 regression).
  fresh();
  release(BULLET);
  edit('README.md', (t) => t.replace(WN, `~~~markdown\n\`\`\`bash\n~~~\n\n${WN}`));
  expectGate('whats-new: a backtick line inside a tilde example above the block still exempts it', 0, 'check-docs-facts: OK');

  // Round 3 repro: the file is scanned unchanged, so a fence run glued to the real closer opens
  // nothing new, and a live count after it is caught. Text sharing the block's first or last
  // line is not whole-line, so the block gets no exemption at all.
  const CLOSER = '<!--/ork-->';
  const afterCloser = (suffix, tail) => (t) => {
    const s = t.indexOf(WN);
    const e = t.indexOf(CLOSER, s) + CLOSER.length;
    return `${t.slice(0, e)}${suffix}${t.slice(e)}${tail}`;
  };
  for (const run of ['~~~', '```']) {
    fresh();
    release(BULLET);
    edit('README.md', afterCloser(run, `\n\n${LIVE}\n`));
    expectGate(`whats-new: ${run} glued to the closing marker hides no live count after it`, 1, '999 skills');
  }
  fresh();
  edit('README.md', afterCloser(` ${LIVE}`, ''));
  expectGate('whats-new: a live count on the closing marker line is caught', 1, '999 skills');
  fresh();
  edit('README.md', (t) => t.replace(WN, `${LIVE} ${WN}`));
  expectGate('whats-new: a live count on the opening marker line is caught', 1, '999 skills');

  // A Windows checkout (core.autocrlf=true) holds README.md and CHANGELOG.md with CRLF; the
  // render is LF. The stamped block must still be exempt, and a live count still caught.
  const crlf = (t) => t.replace(/\r?\n/g, '\r\n');
  fresh();
  release(BULLET);
  edit('README.md', crlf);
  edit('CHANGELOG.md', crlf);
  expectGate('whats-new: CRLF README and CHANGELOG still exempt the stamped block', 0, 'check-docs-facts: OK');
  fresh();
  release(BULLET);
  edit('README.md', (t) => crlf(`${t}\n${LIVE}\n`));
  edit('CHANGELOG.md', crlf);
  expectGate('whats-new: a CRLF README still fails a live count outside the block', 1, '999 skills');

  // README.md only: the exact generated block pasted into an MDX page is scanned there.
  fresh();
  release(BULLET);
  {
    const readme = readFileSync(at('README.md'), 'utf8');
    const s = readme.indexOf(WN);
    const block = readme.slice(s, readme.indexOf('<!--/ork-->', s) + 11);
    edit(OVERVIEW, (t) => `${t}\n${block}\n`);
  }
  expectGate('whats-new: the generated block exempts nothing on an MDX page', 1, `${OVERVIEW}:`);
  fresh();
  edit(OVERVIEW, (t) => `${t}\n${WN}\n${FLOOR}\n<!--/ork-->\n`);
  expectGate('whats-new: a stale floor between markers on an MDX page fails', 1, 'supported floor');

  // Stale generated copy.
  fresh();
  edit('docs/site/lib/generated/site-facts.ts', (t) => t.replace(/"agents\.total": \d+/, '"agents.total": 99'));
  expectGate('stale generated site-facts.ts fails', 1, 'site-facts.ts is stale');

  // No hooks ship since 13.0.0, so the only true hook total is 0: any other number fails.
  fresh();
  edit('docs/site/content/docs/agents/memory-scopes.mdx', (t) => `${t}\n\nOrchestKit ships 14 hooks.\n`);
  expectGate('a hook total on a page fails', 1, '14 hooks');

  // The two listing texts: skills and agents in the plugin manifest, hooks in the marketplace.
  const MANIFEST_JSON = 'manifests/ork.json';
  const MARKET_JSON = '.claude-plugin/marketplace.json';
  const bump = (word) => (t) => t.replace(new RegExp(`(\\d+) ${word}`), (_, n) => `${Number(n) + 1} ${word}`);
  for (const [label, file, change, says] of [
    ['a wrong skill count', MANIFEST_JSON, bump('skills'), 'manifests/ork.json description states "'],
    ['a wrong agent count', MANIFEST_JSON, bump('agents'), 'manifests/ork.json description states "'],
    ['no counts', MANIFEST_JSON, (t) => t.replace(/\d+ skills and \d+ agents/, 'skills and agents'), 'states no "N skills and M agents" count'],
    ['a wrong hook count', MARKET_JSON, t => t.replace(/"description": "[^"]*"/, '"description": "999 hooks"'), 'marketplace.json description states "'],

  ]) {
    fresh();
    edit(file, change);
    expectGate(`${file}: ${label} fails`, 1, says);
  }

  fresh();
  edit(MARKET_JSON, t => t.replace(/"description": "[^"]*"/, '"description": "Tools for developers"'));
  expectGate('a neutral marketplace description passes', 0, 'check-docs-facts: OK');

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
  if (governedMdx.length < 7 || slots === 0) bad(`slot revert: read ${governedMdx.length} governed pages and ${slots} slots; the GOVERNED list was not parsed`);
  else if (silent.length) bad(`slot revert: ${silent.length} of ${slots} Count slots would pass if typed back`, silent.join('\n'));
  else ok(`slot revert: all ${slots} Count slots on ${governedMdx.length} governed pages fail when typed back`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
