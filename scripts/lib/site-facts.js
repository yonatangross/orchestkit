/**
 * Site facts: every count the docs site, the README and the skill references state, derived
 * from the tree in one place.
 *
 * Why: pages typed these numbers by hand and they drifted (#5535, #5558). A pattern gate over
 * prose needed six review rounds and still did not converge. Prose now states no count; it
 * renders one of these facts (<Count k="..." /> on the site, a stamped marker in README.md).
 *
 * One definition per fact:
 * - skills are directories with a SKILL.md; agents are src/agents/*.md minus README, INDEX and
 *   CONTRIBUTING (the rules generate-docs-data.js and stamp-counts.sh use).
 *
 * Used by scripts/generate-site-facts.js (writes the generated copies), scripts/stamp-counts.sh
 * (README markers) and scripts/check-docs-facts.mjs (the gate). tests/ci/test-site-facts.mjs
 * recomputes every fact by a different route and compares.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const NOT_AGENTS = new Set(['README.md', 'INDEX.md', 'CONTRIBUTING.md']);
const MODEL_TIERS = ['opus', 'sonnet', 'haiku', 'inherit'];

function readJson(root, rel) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) {
    throw new Error(`site-facts: missing input ${rel} under ${root}. Every build that runs scripts/stamp-counts.sh or scripts/generate-site-facts.js needs it, so a copied build tree must include it.`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  return m ? m[1] : '';
}

function computeFacts(root) {
  const skillsDir = path.join(root, 'src/skills');
  const skillNames = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, 'SKILL.md')))
    .map((d) => d.name);
  const skillFm = skillNames.map((s) => frontmatter(fs.readFileSync(path.join(skillsDir, s, 'SKILL.md'), 'utf8')));
  const invocable = skillFm.filter((fm) => /^user-invocable:\s*true\s*$/m.test(fm)).length;

  const agentsDir = path.join(root, 'src/agents');
  const agentFiles = fs
    .readdirSync(agentsDir)
    .filter((f) => f.endsWith('.md') && !NOT_AGENTS.has(f))
    .sort();
  const agentsByModel = Object.fromEntries(MODEL_TIERS.map((t) => [t, 0]));
  const mcpGrant = {};
  // Agents whose only MCP grant is this server ("context7 only").
  const mcpOnly = {};
  for (const f of agentFiles) {
    const fm = frontmatter(fs.readFileSync(path.join(agentsDir, f), 'utf8'));
    const model = fm.match(/^model:\s*["']?([\w-]+)/m)?.[1];
    if (!(model in agentsByModel)) {
      throw new Error(`site-facts: src/agents/${f} has model "${model}", not one of ${MODEL_TIERS.join(', ')}`);
    }
    agentsByModel[model]++;
    const servers = new Set([...fm.matchAll(/mcp__([A-Za-z0-9-]+?)__/g)].map((m) => m[1]));
    for (const s of servers) mcpGrant[s] = (mcpGrant[s] || 0) + 1;
    if (servers.size === 1) {
      const [only] = servers;
      mcpOnly[only] = (mcpOnly[only] || 0) + 1;
    }
  }

  // Rules: the files the Cursor export turns into the plugin's `rules` key
  // (scripts/_cursor-export.py export_rules: every *.md in src/rules and src/shared/rules, and a
  // slug collision aborts the build, so files and exported rules are one-to-one). Skill rule
  // files under src/skills/*/rules are not part of this set.
  const ruleFiles = ['src/rules', 'src/shared/rules'].flatMap((dir) => {
    const abs = path.join(root, dir);
    return fs.existsSync(abs) ? fs.readdirSync(abs).filter((f) => f.endsWith('.md')) : [];
  });
  if (ruleFiles.length === 0) {
    throw new Error(`site-facts: no rule files under src/rules or src/shared/rules in ${root}. A copied build tree must include them.`);
  }

  const cc = readJson(root, 'shared/cc-support.json');

  // No release version here: release-please bumps package.json without regenerating the
  // generated copy, so a version fact went stale on every release (#5572). The site reads
  // its version from manifests/ork.json, which release-please does bump.
  const facts = {
    skills: {
      total: skillNames.length,
      invocable,
    },
    agents: { total: agentFiles.length, byModel: agentsByModel },
    rules: { total: ruleFiles.length },
    mcpGrant: Object.fromEntries(Object.entries(mcpGrant).sort(([a], [b]) => a.localeCompare(b))),
    mcpOnly: Object.fromEntries(Object.entries(mcpOnly).sort(([a], [b]) => a.localeCompare(b))),
    cc: { floor: cc.supported_floor, latest: cc.latest_known },
  };

  return facts;
}

/**
 * Flat dotted keys, the vocabulary pages use: <Count k="agents.byModel.sonnet" />.
 * The short legacy keys (skills, agents, commands, references, ork) map onto
 * the same facts so existing pages keep working.
 */
function flatFacts(facts) {
  const flat = {};
  const walk = (obj, prefix) => {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v !== null && typeof v === 'object') walk(v, key);
      else if (typeof v === 'number') flat[key] = v;
    }
  };
  walk({ skills: facts.skills, agents: facts.agents, rules: facts.rules, mcpGrant: facts.mcpGrant, mcpOnly: facts.mcpOnly }, '');
  Object.assign(flat, {
    skills: facts.skills.total,
    agents: facts.agents.total,
    commands: facts.skills.invocable,
    rules: facts.rules.total,
    references: facts.skills.total - facts.skills.invocable,
    ork: facts.skills.total,
  });
  return Object.fromEntries(Object.entries(flat).sort(([a], [b]) => a.localeCompare(b)));
}

module.exports = { computeFacts, flatFacts, MODEL_TIERS };

// `node scripts/lib/site-facts.js --markers` prints dotted.key=value lines for
// scripts/stamp-counts.sh; with no flag it prints the flat facts as JSON.
if (require.main === module) {
  const root = path.resolve(__dirname, '..', '..');
  const flat = flatFacts(computeFacts(root));
  if (process.argv.includes('--markers')) {
    for (const [k, v] of Object.entries(flat)) console.log(`${k}=${v}`);
  } else {
    console.log(JSON.stringify(flat, null, 2));
  }
}
