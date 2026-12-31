/**
 * Library stations: every skill and agent placed at the one workflow station where it acts.
 *
 * Used by scripts/generate-docs-data.js to write docs/site/lib/generated/library-data.ts, the data
 * behind the home page library. The rules moved here from a desk script (real-map/stations.py) so
 * the site and the generator can never disagree.
 *
 * Rules:
 * - A skill or agent named in SKILL_STATION or AGENT_STATION goes there; every other one is a
 *   pattern or knowledge item loaded by the agents that build, so it goes to "build".
 * - A rule that names a skill or agent that no longer exists is caught by stalePlacements(), which
 *   tests/unit/test-library-stations.mjs runs on the real tree.
 */

const STATIONS = [
  { key: 'ask', label: 'Ask', line: 'A plain request comes in; the front door picks the skill.' },
  { key: 'plan', label: 'Plan', line: 'Research and plan before code: options, scores, a written plan.' },
  { key: 'build', label: 'Build', line: 'Agents work in parallel, each with the pattern skills it loads.' },
  { key: 'guard', label: 'Guard', line: 'Security patterns and probes check the claim before it counts.' },
  { key: 'check', label: 'Check', line: 'Review, tests and browser checks grade the work.' },
  { key: 'ship', label: 'Ship', line: 'Commit, PR, CI and release.' },
  { key: 'remember', label: 'Remember', line: 'Decisions and telemetry carry into the next session.' },
];

const DEFAULT_STATION = 'build';

const SKILL_STATION = invert({
  ask: ['auto', 'help', 'setup', 'doctor', 'dev', 'page-serve', 'glyph'],
  plan: [
    'brainstorm', 'assess',
    'write-prd', 'visualize-plan',
    'business-case',
  ],
  guard: ['security-patterns', 'paired-probe'],
  check: [
    'review-pr', 'verify', 'expect', 'cover', 'testing-unit',
  ],
  ship: [
    'commit', 'create-pr', 'ci-debug', 'devops-deployment',
    'conduct', 'fix-issue', 'disk-cleanup',
  ],
  remember: [
    'memory', 'analytics',
    'chain-patterns', 
  ],
});

const AGENT_STATION = invert({
  plan: ['product-strategist', 'market-intelligence', 'system-design-reviewer', 'workflow-architect', 'web-research-analyst'],
  guard: ['security-auditor'],
  check: ['code-quality-reviewer', 'test-generator', 'expect-agent', 'eval-runner', 'debug-investigator'],
  ship: ['ci-cd-engineer', 'deployment-manager', 'release-engineer', 'git-operations-engineer', 'infrastructure-architect', 'monitoring-engineer'],
});

function invert(byStation) {
  const out = {};
  for (const [station, names] of Object.entries(byStation)) {
    for (const name of names) {
      if (out[name]) throw new Error(`library-stations: ${name} is placed twice (${out[name]}, ${station})`);
      out[name] = station;
    }
  }
  return out;
}

/**
 * Build the library: one item per skill and agent, each with its station.
 * skills: { name: { description, userInvocable } }; agents: { name: { description, keywords, model } }.
 */
function buildLibrary({ skills, agents }) {
  const items = [];
  for (const name of Object.keys(skills).sort()) {
    const s = skills[name];
    items.push({
      id: `skill:${name}`,
      kind: 'skill',
      name,
      station: SKILL_STATION[name] || DEFAULT_STATION,
      description: s.description || '',
      command: Boolean(s.userInvocable),
    });
  }
  for (const name of Object.keys(agents).sort()) {
    const a = agents[name];
    items.push({
      id: `agent:${name}`,
      kind: 'agent',
      name,
      station: AGENT_STATION[name] || DEFAULT_STATION,
      description: a.description || '',
      // metadata.keywords, searched with the name and description (lib/library-view.ts).
      keywords: a.keywords || [],
      model: a.model || null,
    });
  }
  const stations = STATIONS.map((s) => {
    const mine = items.filter((i) => i.station === s.key);
    return {
      ...s,
      skills: mine.filter((i) => i.kind === 'skill').length,
      agents: mine.filter((i) => i.kind === 'agent').length,
    };
  });
  const counts = {
    items: items.length,
    skills: items.filter((i) => i.kind === 'skill').length,
    agents: items.filter((i) => i.kind === 'agent').length,
  };
  return { stations, items, counts };
}

/**
 * Names placed at a station that the given skills or agents do not contain (a renamed or removed item
 * whose rule went stale). Not checked inside buildLibrary: the generator also runs on partial fixture
 * trees (tests/unit/test-docs-gen-skip-pycache.sh), where most placed names are absent by design. The
 * unit test calls this against the real tree.
 */
function stalePlacements(skillNames, agentNames) {
  const skills = new Set(skillNames);
  const agents = new Set(agentNames);
  return [
    ...Object.keys(SKILL_STATION).filter((n) => !skills.has(n)).map((n) => `skill ${n}`),
    ...Object.keys(AGENT_STATION).filter((n) => !agents.has(n)).map((n) => `agent ${n}`),
  ];
}

module.exports = { STATIONS, DEFAULT_STATION, SKILL_STATION, AGENT_STATION, buildLibrary, stalePlacements };
