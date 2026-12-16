#!/usr/bin/env node
/**
 * The stale-count scan (#5827): check-docs-facts reads EVERY live surface, not an inclusion list.
 *
 * Before: only 14 GOVERNED pages and the docs content were read, so "36 agents" in a component,
 * a lib comment, a skill reference or a script outlived the 33-agent tree. This file pins:
 *   A. the detector, table-driven (stale totals, true subsets, qualified subsets, look-alikes);
 *   B. the gate end to end on a scratch copy: the clean copy passes, a stale count planted in
 *      files the old inclusion list never covered fails (and names the file), the same count
 *      inside an excluded path or under an ignore marker passes, a stale starter size fails;
 *   C. the real tree passes (the clean-tree control CI relies on);
 *   D. the EXCLUDED list cannot rot: every entry carries a reason and still matches something.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXCLUDED, expectedFrom, liveFiles, staleClaimsInText, starterSizeOf } from '../../scripts/lib/count-literals.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { computeFacts, flatFacts } = require(join(ROOT, 'scripts/lib/site-facts.js'));
let failed = 0;
let passed = 0;
const ok = (label) => { passed++; console.log(`PASS: ${label}`); };
const bad = (label, detail = '') => { failed++; console.error(`FAIL: ${label}${detail ? `\n${detail}` : ''}`); };

// ── A. Detector ──────────────────────────────────────────────────────────────
// A fixed fake tree so the table does not move when the real catalog does.
const FLAT = { skills: 67, 'skills.total': 67, 'skills.invocable': 37, agents: 33, 'agents.total': 33, 'mcpGrant.context7': 28, hooks: 129, 'hooks.total': 129, 'hooks.global': 119, commands: 37 };
const EXPECT = expectedFrom(FLAT, 8);
// [label, text, want number of stale claims]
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
  ['current skills total passes', 'OrchestKit ships 67 skills.', 0],
  ['current agents total passes', '33 agents grant tools.', 0],
  ['current hooks total passes', '129 hooks in all.', 0],
  ['current wrapper total passes', '37 wrappers', 0],
  ['current starter passes', 'Starter 8 from measured installs', 0],
  ['a true subset passes while it is true', '28 agents grant context7', 0],
  ['the same subset fails the day it moves', '29 agents grant context7', 1],
  ['qualified subset is not a total', '23 sonnet agents and 119 global hooks', 0],
  ['small numbers are subsets', 'Spawn 5 agents in parallel with 12 skills loaded', 0],
  ['eval runs are not catalog agents', 'the suite is 23 cases, 46 agent runs per pass', 0],
  ['tool calls are not catalog agents', 'out of 481 Agent calls', 0],
  ['thousands separator', 'at most 1,024 hooks and 4,096 skills', 0],
  ['version is not a count', 'Claude Code 2.1.200 skills', 0],
  ['url is not a count', 'see https://example.com/36-agents and [guide](/docs/36 agents)', 0],
  ['date is not a count', 'On 2026-12-04 the agents were recounted.', 0],
  ['ignore marker with a reason', 'Devin lists 76 skills <!-- docs-facts-ignore: dated Devin measurement -->', 0],
  ['bare ignore marker does not exempt', 'The old roster had 36 agents docs-facts-ignore', 1],
  ['stamped marker is not a count', '<!--ork:agents-->36<!--/ork--> agents', 0],
];
for (const [label, text, want] of CASES) {
  const got = staleClaimsInText(text, EXPECT).length;
  if (got === want) ok(`${label} (${got})`);
  else bad(`${label}: want ${want}, got ${got}`, JSON.stringify(staleClaimsInText(text, EXPECT)));
}
// With no starter size known (a tree without host-installs.ts) the starter rule stays quiet.
if (staleClaimsInText('Starter 12', expectedFrom(FLAT, null)).length === 0) ok('no starter size known: the starter rule is skipped');
else bad('starter rule fired without a known starter size');

// ── B. The gate on a scratch copy of the tree ────────────────────────────────
const SCRATCH = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ork-stale-counts-'));
const GATE = join(ROOT, 'scripts/check-docs-facts.mjs');
const COPY = [
  'bin/count-hooks.sh', 'src/agents', 'src/skills', 'src/hooks/hooks.json', 'manifests/ork.json',
  'shared/cc-support.json', 'package.json', 'plugins/ork/hooks/hooks.json',
  'docs/site/content/docs', 'docs/site/lib/generated/site-facts.ts', 'docs/site/lib/host-installs.ts',
  'docs/site/lib/host-support.ts', 'docs/site/components/setup-wizard.tsx', 'plugins/ork/.cursor-plugin',
  'README.md', 'CHANGELOG.md', 'configs/docs-facts-baseline.json', '.claude-plugin/marketplace.json',
];
const at = (rel) => join(SCRATCH, rel);
function plant(rel, text) {
  mkdirSync(dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), text);
}
const gate = () => spawnSync('node', [GATE, '--root', SCRATCH], { encoding: 'utf8' });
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
  ];
  for (const [rel, text] of PLANTED) {
    fresh();
    plant(rel, text);
    expectGate(`a stale count in ${rel}, outside the old inclusion list, fails`, 1, `${rel}:`);
  }

  // The skills.sh starter size is compared with the -s flags in host-installs.ts.
  fresh();
  plant('docs/site/components/starter-note.tsx', 'to the starter 12.\n');
  expectGate('a stale starter size fails and names the real one', 1, 'the skills.sh starter ships');

  // Explicit exclusions stay quiet: history, dated plans, frozen fixtures, copies.
  for (const rel of ['CHANGELOG.md', 'docs/audits/some-audit.md', 'docs/fix--thing/index.html', 'tests/fixtures/old.sh', 'plugins/ork/skills/old.md', 'src/skills/doctor/references/version-compatibility.md']) {
    fresh();
    // CHANGELOG.md feeds the README What's New block, so a stale line is appended, not swapped in.
    const stale = '36 agents and 163 hooks, as of that release.\n';
    plant(rel, rel === 'CHANGELOG.md' ? `${readFileSync(at(rel), 'utf8')}\n${stale}` : stale);
    expectGate(`${rel} is excluded: a stale count there passes`, 0);
  }

  // An ignore marker with a reason passes anywhere; the reason is mandatory.
  fresh();
  plant('docs/site/lib/dated.ts', '// 76 skills listed on Devin <!-- docs-facts-ignore: dated measurement on Devin CLI -->\n');
  expectGate('an ignore marker with a reason exempts the line', 0);
  fresh();
  plant('docs/site/lib/undated.ts', '// 76 skills listed on Devin docs-facts-ignore\n');
  expectGate('a bare ignore marker does not exempt the line', 1, 'docs/site/lib/undated.ts:');
} finally {
  rmSync(SCRATCH, { recursive: true, force: true });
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
  // Surfaces the old inclusion list never reached are in the scan.
  for (const rel of ['docs/site/lib/host-installs.ts', 'docs/site/components/setup-wizard.tsx', 'scripts/stamp-counts.sh', 'src/skills/setup/SKILL.md', 'README.md']) {
    if (files.includes(rel)) ok(`${rel} is scanned`);
    else bad(`${rel} is not scanned`);
  }
}

// ── D. The exclusion list cannot rot ─────────────────────────────────────────
const live = new Set(liveFiles(ROOT));
for (const [match, reason] of EXCLUDED) {
  const name = match instanceof RegExp ? match.source : match;
  if (typeof reason !== 'string' || reason.length < 10) { bad(`exclusion ${name} has no reason`); continue; }
  if (match instanceof RegExp) { ok(`exclusion ${name} has a reason`); continue; }
  // A string entry must still name a path that exists somewhere in the tree.
  const probes = [match, ...(match.endsWith('/') ? [] : [])];
  const exists = probes.some((p) => existsSync(join(ROOT, p))) || (match.endsWith('/') && ['', 'docs/site/', 'src/hooks/', 'docs/site/src/'].some((base) => existsSync(join(ROOT, base, match))));
  if (exists && !live.has(match)) ok(`exclusion ${name} has a reason and still exists`);
  else bad(`exclusion ${name} names nothing in the tree (remove it) or is still scanned`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
