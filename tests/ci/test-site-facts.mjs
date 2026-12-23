#!/usr/bin/env node
/**
 * scripts/lib/site-facts.js is the one source the docs site renders counts from. This test
 * recomputes every fact by a DIFFERENT route and compares, so a bug in the module cannot agree
 * with itself:
 *   skills       git ls-files of src/skills/<name>/SKILL.md; core and extras from the BUILT
 *                plugin trees (directories, not files: CONTRIBUTING-SKILLS.md sits there)
 *   agents       git ls-files of src/agents; the model split from generate-docs-data.js's own
 *                frontmatter parser (AGENTS in shared-data.ts)
 *   mcpGrant     git grep -l of mcp__<server>__ under src/agents
 *   hooks        bin/count-hooks.sh, the hooks.json description, TOTALS.hooks in shared-data.ts,
 *                and raw `"type": "command"` lines in the shipped plugins/ork-guards/hooks/hooks.json
 *   cc           MIN_CC_VERSION in src/hooks/src/lib/cc-version-matrix.ts and the newest file
 *                in shared/cc-snapshots
 * No release version: release-please bumps package.json but never regenerates this file, so a
 * version here went stale on every release and turned Build red (#5572).
 * It also checks the committed generated copy is current.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { computeFacts, flatFacts } = require(join(ROOT, 'scripts/lib/site-facts.js'));
const { render, OUT_REL } = require(join(ROOT, 'scripts/generate-site-facts.js'));

let failed = 0;
let passed = 0;
function eq(label, got, want) {
  if (got === want) { passed++; console.log(`PASS: ${label} (${got})`); }
  else { failed++; console.error(`FAIL: ${label}: site-facts says ${got}, independent count says ${want}`); }
}
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).split('\n').filter(Boolean);
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const dirsIn = (rel) => readdirSync(join(ROOT, rel)).filter((n) => statSync(join(ROOT, rel, n)).isDirectory()).length;

const facts = computeFacts(ROOT);

// Skills
eq('skills.total = tracked src/skills/<name>/SKILL.md', facts.skills.total, git('ls-files', 'src/skills/*/SKILL.md').filter((p) => p.split('/').length === 4).length);
eq('skills.total = skill directories in plugins/ork/skills', facts.skills.total, dirsIn('plugins/ork/skills'));

// Agents
const agentFiles = git('ls-files', 'src/agents/*.md').filter((p) => !/\/(README|INDEX|CONTRIBUTING)\.md$/.test(p));
eq('agents.total = tracked src/agents/*.md', facts.agents.total, agentFiles.length);
eq('agents.total = plugins/ork/agents', facts.agents.total, readdirSync(join(ROOT, 'plugins/ork/agents')).filter((f) => f.endsWith('.md')).length);
const shared = read('docs/site/lib/generated/shared-data.ts');
const sharedModels = [...shared.matchAll(/"model": "(\w+)"/g)].map((m) => m[1]);
for (const tier of ['opus', 'sonnet', 'haiku', 'inherit']) {
  eq(`agents.byModel.${tier} = AGENTS in shared-data.ts`, facts.agents.byModel[tier], sharedModels.filter((m) => m === tier).length);
}

// MCP grants: every server the module reports, recounted from the frontmatter block of the
// BUILT agents (plugins/ork/agents). Frontmatter only: six agents name mcp__memory__* in their
// prompt body without granting it, and a body mention is not a grant.
const builtFm = readdirSync(join(ROOT, 'plugins/ork/agents'))
  .filter((f) => f.endsWith('.md'))
  .map((f) => read(`plugins/ork/agents/${f}`).split(/^---$/m)[1] ?? '');
for (const [server, n] of Object.entries(facts.mcpGrant)) {
  eq(`mcpGrant.${server} = built agent frontmatter naming mcp__${server}__`, n, builtFm.filter((fm) => fm.includes(`mcp__${server}__`)).length);
}

// Rules: the Cursor export of src/rules and src/shared/rules (scripts/_cursor-export.py)
const ruleFiles = git('ls-files', 'src/rules/*.md', 'src/shared/rules/*.md');
eq('rules.total = tracked src/rules and src/shared/rules *.md', facts.rules.total, ruleFiles.length);
eq('rules.total = plugins/ork/.cursor-plugin/rules *.mdc', facts.rules.total, readdirSync(join(ROOT, 'plugins/ork/.cursor-plugin/rules')).filter((f) => f.endsWith('.mdc')).length);

// Hooks
const sh = execFileSync('bash', [join(ROOT, 'bin/count-hooks.sh')], { encoding: 'utf8' });
const [, g, a, s, t] = sh.match(/GLOBAL=(\d+) AGENT=(\d+) SKILL=(\d+) TOTAL=(\d+)/).map(Number);
eq('hooks.global = count-hooks.sh GLOBAL', facts.hooks.global, g);
eq('hooks.agent = count-hooks.sh AGENT', facts.hooks.agent, a);
eq('hooks.skill = count-hooks.sh SKILL', facts.hooks.skill, s);
eq('hooks.total = count-hooks.sh TOTAL', facts.hooks.total, t);
const desc = JSON.parse(read('src/hooks/hooks.json')).description.match(/= (\d+) total hooks/);
eq('hooks.total = hooks.json description', facts.hooks.total, Number(desc?.[1]));
eq('hooks.total = TOTALS.hooks in shared-data.ts', facts.hooks.total, Number(shared.match(/"hooks": (\d+)/)[1]));
eq('hooks.byEvent sums to hooks.global', Object.values(facts.hooks.byEvent).reduce((x, y) => x + y, 0), facts.hooks.global);
eq('hooks.events = top-level keys of hooks.json', facts.hooks.events, Object.keys(JSON.parse(read('src/hooks/hooks.json')).hooks).length);
eq('hooks.shipped = "type": "command" lines in plugins/ork-guards/hooks/hooks.json', facts.hooks.shipped, (read('plugins/ork-guards/hooks/hooks.json').match(/"type": "(command|http)"/g) || []).length);

// Claude Code
eq('cc.floor = MIN_CC_VERSION in cc-version-matrix.ts', facts.cc.floor, read('src/hooks/src/lib/cc-version-matrix.ts').match(/MIN_CC_VERSION = '([^']+)'/)[1]);
const snapshots = readdirSync(join(ROOT, 'shared/cc-snapshots'))
  .map((f) => f.match(/^(\d+)\.(\d+)\.(\d+)\.md$/))
  .filter(Boolean)
  .sort((x, y) => x[1] - y[1] || x[2] - y[2] || x[3] - y[3]);
const newest = snapshots.at(-1);
eq('cc.latest = newest shared/cc-snapshots file', facts.cc.latest, `${newest[1]}.${newest[2]}.${newest[3]}`);

// No release version in the facts (see the header).
eq('no version fact', 'version' in facts, false);

// Generated copy
eq(`${OUT_REL} is current`, read(OUT_REL) === render(facts), true);

// Every flat key is a finite number (Count renders it as text).
const bad = Object.entries(flatFacts(facts)).filter(([, v]) => !Number.isFinite(v));
eq('every flat fact key is a finite number', bad.length, 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
