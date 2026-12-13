#!/usr/bin/env node
/**
 * OrchestKit Docs Data Generator
 *
 * FULLY DYNAMIC: Extracts ALL data from source files.
 * - totals: Counted from actual files
 * - plugins: skillCount from manifests + src/skills
 * - skillsSummary: Generated from skill tags
 * - skillsDetailed: Full metadata from SKILL.md
 *
 * Usage:
 *   node scripts/generate-docs-data.js
 *   npm run generate:docs-data
 */

const fs = require('fs');
const path = require('path');
// #2338: model vocabulary single source of truth
const modelShortNames = require('../src/hooks/src/lib/models.vocab.json').shortNames;
const crypto = require('crypto');
const { parseYamlFrontmatter } = require('./lib/parse-frontmatter');
const { slugLabel } = require('./lib/slug-label');
const { tagPluginVersions } = require('./lib/release-version-marker');
const { buildLibrary, listHooks } = require('./lib/library-stations');
const { buildLibraryHosts } = require('./lib/library-hosts');

// Paths
const PROJECT_ROOT = path.join(__dirname, '..');
const SKILLS_DIR = path.join(PROJECT_ROOT, 'src', 'skills');
const AGENTS_DIR = path.join(PROJECT_ROOT, 'src', 'agents');
const MANIFESTS_DIR = path.join(PROJECT_ROOT, 'manifests');
const HOOKS_DIR = path.join(PROJECT_ROOT, 'src', 'hooks');
const TS_OUTPUT_FILE = path.join(PROJECT_ROOT, 'docs', 'site', 'lib', 'playground-data.ts');
const TS_OUTPUT_DIR = path.join(PROJECT_ROOT, 'docs', 'site', 'lib', 'generated');
// Skill directories served at /.well-known/agent-skills/<name>/ (SKILL.md byte-exact).
// The discovery index digest is the SHA-256 of these same bytes, and both are
// written by one run of this script, so a deploy serves what it advertises.
const AGENT_SKILLS_PUBLIC_DIR = path.join(PROJECT_ROOT, 'docs', 'site', 'public', '.well-known', 'agent-skills');

/**
 * Read MIN_CC_VERSION from the hooks source of truth.
 */
function getMinCcVersion() {
  const matrixFile = path.join(HOOKS_DIR, 'src', 'lib', 'cc-version-matrix.ts');
  const content = fs.readFileSync(matrixFile, 'utf-8');
  const match = content.match(/MIN_CC_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!match) throw new Error('Could not extract MIN_CC_VERSION from cc-version-matrix.ts');
  return match[1];
}

// Colors for console output
const CYAN = '\x1b[36m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const NC = '\x1b[0m';

/**
 * Scan folder structure of a skill directory
 */
function scanFolderStructure(skillPath) {
  const structure = {};
  const knownFolders = ['references', 'assets', 'scripts', 'checklists'];

  for (const folder of knownFolders) {
    const folderPath = path.join(skillPath, folder);
    if (fs.existsSync(folderPath) && fs.statSync(folderPath).isDirectory()) {
      const files = fs.readdirSync(folderPath)
        .filter(f => !f.startsWith('.'))
        // Generated docs must be a pure function of tracked inputs. Local
        // Python runs leave __pycache__/ and *.pyc/*.pyo under scripts/; those
        // are gitignored and must not land in skills-data.ts (#4367/#4373/#4358).
        .filter(f => f !== '__pycache__' && !f.endsWith('.pyc') && !f.endsWith('.pyo'))
        .sort();
      structure[folder] = files;
    }
  }

  return structure;
}

// Only real HTML tag names are stripped. Anything else between angle brackets is
// prose: SKILL.md is full of placeholders like `<slug>.html` and `<name>`, and a
// blanket `<[^>]+>` strip silently ate them.
// The executable/embedding tags are listed too. They never legitimately appear in
// a skill heading, and leaving them out would let `<sc<span>ript>` collapse into a
// `<script>` the allowlist then refuses to touch.
const HTML_TAG_NAMES =
  'a|abbr|b|blockquote|br|code|dd|details|div|dl|dt|em|h[1-6]|hr|i|img|kbd|li|' +
  'ol|p|pre|q|s|samp|small|span|strong|sub|summary|sup|table|tbody|td|tfoot|th|' +
  'thead|tr|u|ul|var|' +
  'script|style|iframe|object|embed|link|meta|noscript|template|svg|math';
const HTML_TAG_RE = new RegExp(`</?(?:${HTML_TAG_NAMES})(?:\\s[^>]*)?/?>`, 'gi');

/**
 * Remove HTML tags, repeating until the string stops changing.
 *
 * The loop is the point: one pass is incomplete sanitization, because removing
 * the inner match of `<scr<script>ipt>` splices the remainder back together into
 * a live `<script>`. Flagged by CodeQL as js/incomplete-multi-character-sanitization.
 */
function stripHtmlTags(s) {
  let out = String(s);
  let prev;
  do {
    prev = out;
    out = out.replace(HTML_TAG_RE, '');
  } while (out !== prev);
  return out;
}

/**
 * Strip markdown emphasis/code/links down to plain text.
 */
function plainText(s) {
  return stripHtmlTags(
    String(s)
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]*)\*\*/g, '$1')
      .replace(/\*([^*]*)\*/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** Node labels are chips in a graph; anything past ~44 chars wraps badly. */
function truncateLabel(s, max = 44) {
  const t = String(s).trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1).replace(/[\s—,:-]+$/, '') + '…';
}

/**
 * Split "**2. Divergent Exploration** (optional)" into
 * { num: "2", label: "Divergent Exploration", optional: true }.
 * Falls back to the whole cell as the label when there is no leading number.
 */
function splitPhaseCell(cell) {
  const text = plainText(cell);
  const optional = /\(optional|\(signal-fired|\boptional\b/i.test(text);
  const stripped = text.replace(/\((?:optional|signal-fired)[^)]*\)/gi, '').trim();
  const m = /^([0-9]+(?:\.[0-9]+)?[a-z]?)[.)]?\s+(.*)$/.exec(stripped);
  if (m) return { num: m[1], label: truncateLabel(m[2].trim()), optional };
  return { num: "", label: truncateLabel(stripped), optional };
}

/**
 * Derive a flow graph from a SKILL.md body. Three tiers, measured across the
 * 114 shipped skills:
 *
 *   tier "table"    : a `| Phase | Activities | Output |` table exists. Parses
 *                     into a full pipeline with per-node activities AND output.
 *   tier "headings" : no table, but `## STEP n:` / `## Phase n:` headings exist.
 *                     Labels derive cleanly; output is left null.
 *   tier "sections" : neither. These are mostly reference/pattern skills with no
 *                     pipeline at all, so we render a capability map (section
 *                     chips, no arrows) rather than faking a sequence.
 *
 * Returns null when even the section map would be noise (< 3 sections).
 */
function extractSkillFlow(body) {
  const lines = body.split('\n');

  // --- pre-flight nodes: "## STEP <n>: <Label>" with n < 1 (-1, 0, 0a, 0.5 …)
  // These are setup/gating steps and are visually de-emphasised.
  const pre = [];
  const headingNodes = [];
  const headingRe = /^#{2,3}\s+(?:STEP|Step|Phase)\s+(-?[0-9]+(?:\.[0-9]+)?[a-z]?)\s*[:—-]\s*(.+)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = headingRe.exec(lines[i]);
    if (!m) continue;
    const num = m[1];
    const label = truncateLabel(plainText(m[2]).replace(/\s*\([^)]*\)\s*$/, '').trim());
    if (!label) continue;
    // first non-empty, non-fence prose line under the heading becomes "does"
    let does = '';
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
      const t = lines[j].trim();
      if (!t || t.startsWith('#')) { if (t.startsWith('#')) break; continue; }
      if (t.startsWith('```') || t.startsWith('|') || t.startsWith('>')) break;
      does = plainText(t);
      break;
    }
    const node = { num: `STEP ${num}`, label, does, out: null, tag: null };
    if (parseFloat(num) < 1) pre.push(node);
    else headingNodes.push({ ...node, num });
  }

  // Heading-derived lanes render with arrows, which asserts an execution
  // sequence — so they must be ordered by the STEP NUMBER, not by where the
  // heading happens to sit in the file. cover/SKILL.md declares Step -0.5
  // before Step -1, so file order rendered "-0.5 → -1 → 0" and the arrows
  // claimed an order the numbering contradicts.
  //
  // Only these two lanes are sorted. A table-derived core lane keeps its row
  // order, because there the author's row sequence IS the declaration and its
  // first column is not always numeric.
  const byStepNumber = (a, b) => parseFloat(a.num.replace(/^STEP /, '')) - parseFloat(b.num.replace(/^STEP /, ''));
  pre.sort(byStepNumber);
  headingNodes.sort(byStepNumber);

  // --- core nodes: prefer the phase table, else the >= 1 headings
  const core = [];
  const emit = [];
  let tier = null;

  // A SKILL.md can hold several `| Phase | … |` tables. assess has a
  // "Phase | Handoff File | Contents" table whose first column is a bare
  // number, which yields nodes labelled "0", "1", "2". So: collect every
  // candidate, prefer an Activities/Output header, and reject any table whose
  // rows do not actually carry phase names.
  const tableHeader = /^\|\s*(?:Phase|Step|Stage)\s*\|\s*([^|]+)\|\s*([^|]+)\|/i;

  function parseTableAt(headerIdx) {
    const rows = [];
    for (let i = headerIdx + 2; i < lines.length; i++) {
      const row = lines[i];
      if (!row.trim().startsWith('|')) break;
      const cells = row.split('|').slice(1, -1);
      if (cells.length < 2) break;
      const { num, label, optional } = splitPhaseCell(cells[0]);
      if (!label) continue;
      rows.push({
        num: num || String(rows.length + 1),
        label,
        does: plainText(cells[1] || ''),
        out: cells[2] ? plainText(cells[2]) : null,
        tag: optional ? 'optional' : null,
      });
    }
    // A real phase table names its phases; a lookup table labels them "0"/"1".
    const named = rows.filter((r) => !/^[0-9.]*$/.test(r.label)).length;
    return named >= 2 && named >= rows.length / 2 ? rows : null;
  }

  let best = null;
  for (let i = 0; i < lines.length; i++) {
    const m = tableHeader.exec(lines[i]);
    if (!m) continue;
    const rows = parseTableAt(i);
    if (!rows) continue;
    // Header naming activities + output is the canonical shape, so take it and stop.
    const canonical =
      /activit|action|does|work/i.test(m[1]) && /output|result|yield|produce/i.test(m[2]);
    if (canonical) { best = rows; break; }
    if (!best) best = rows;
  }

  if (best) {
    tier = 'table';
    for (const node of best) (node.tag === 'optional' ? emit : core).push(node);
  }

  if (core.length === 0 && headingNodes.length > 0) {
    tier = 'headings';
    core.push(...headingNodes);
  }

  // --- tier 3: no pipeline, so render a capability map of the section headings.
  // Most skills here are reference/pattern libraries whose ## headings ARE the
  // capability list (security-patterns: Authentication / Defense-in-Depth /
  // OWASP Top 10 / …). The scaffolding headings every SKILL.md carries are
  // dropped, because "Quick Start | Related Skills" describes nothing. When
  // that leaves too little, the ### subsections carry the real content instead
  // (ai-ui-generation keeps everything under a generic "Rule Details").
  if (core.length === 0) {
    const scaffolding = new Set([
      'quick reference', 'rules quick reference', 'quick start', 'rule details',
      'detailed documentation', 'related skills', 'see also', 'references',
      'reference', 'notes', 'changelog', 'argument resolution', 'success criteria',
      'output format', 'overview', 'table of contents', 'when to use this skill',
    ]);
    const collect = (level) => {
      const out = [];
      const re = level === 2 ? /^##\s+(?!#)(.+)$/ : /^###\s+(?!#)(.+)$/;
      for (const line of lines) {
        const m = re.exec(line);
        if (!m) continue;
        const label = truncateLabel(plainText(m[1]).replace(/^[^\w(]+/, '').trim());
        if (!label || scaffolding.has(label.toLowerCase().replace(/\s*\(.*$/, '').trim())) continue;
        if (out.some((s) => s.label === label)) continue;
        out.push({ num: '', label, does: '', out: null, tag: null });
      }
      return out;
    };
    let sections = collect(2);
    if (sections.length < 5) {
      for (const s of collect(3)) {
        if (!sections.some((x) => x.label === s.label)) sections.push(s);
      }
    }
    if (sections.length < 3) return null;
    return {
      tier: 'sections',
      lanes: [{ id: 'map', label: 'What it covers', nodes: sections.slice(0, 14) }],
    };
  }

  const lanes = [];
  if (pre.length) lanes.push({ id: 'pre', label: 'Pre-flight', nodes: pre.slice(0, 8) });
  lanes.push({ id: 'core', label: tier === 'table' ? 'Phases' : 'Steps', nodes: core.slice(0, 16) });
  if (emit.length) lanes.push({ id: 'emit', label: 'Optional tails', nodes: emit.slice(0, 6) });

  return { tier, lanes };
}

/**
 * allowed-tools as a list: a space-separated string splits on whitespace,
 * a YAML list passes through, anything missing becomes [].
 */
function toolList(value) {
  return typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : value || [];
}

/**
 * Extract skill metadata from SKILL.md
 */
function extractSkillMetadata(skillName, skillPath) {
  const skillMdPath = path.join(skillPath, 'SKILL.md');

  if (!fs.existsSync(skillMdPath)) {
    console.log(`${YELLOW}  Warning: No SKILL.md found for ${skillName}${NC}`);
    return null;
  }

  const raw = fs.readFileSync(skillMdPath);
  const content = raw.toString('utf-8');
  const { frontmatter, body } = parseYamlFrontmatter(content);

  // Scan folder structure
  const structure = scanFolderStructure(skillPath);

  // Truncate body content for reasonable size (first 3000 chars)
  const truncatedBody = body.trim().slice(0, 3000);
  const bodyTruncated = body.trim().length > 3000;

  // SHA-256 of the raw SKILL.md bytes (the Buffer, not a re-encoded string).
  // writeAgentSkillArtifacts() publishes these same bytes on the site, and the
  // discovery index (/.well-known/agent-skills/index.json) advertises this
  // digest for them; enforced by docs/site/__tests__/agent-skills-digest.test.ts.
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');

  return {
    name: frontmatter.name || skillName,
    description: displayText(frontmatter.description || ''),
    version: frontmatter.version || '1.0.0',
    sha256,
    author: frontmatter.author || 'OrchestKit',
    tags: frontmatter.tags || [],
    userInvocable: frontmatter['user-invocable'] === true,
    context: frontmatter.context || 'fork',
    // Frontmatter allows a space-separated string (the normalised form) or a
    // YAML list; the generated field is always string[].
    allowedTools: toolList(frontmatter['allowed-tools']),
    skills: frontmatter.skills || [],
    // The fork agent for a task skill, else the owning agent a guideline
    // skill records under metadata (it no longer forks, ork-ref-skill-fork).
    agent: frontmatter.agent || frontmatter.metadata?.['owner-agent'] || null,
    complexity: frontmatter.complexity || 'low',
    structure: structure,
    // Derived from the FULL body on purpose: `content` below is truncated at
    // 3000 chars, which lands short of most phase tables.
    flow: displayDeep(extractSkillFlow(body)),
    content: displayMarkdown(truncatedBody),
    contentTruncated: bodyTruncated
  };
}

/**
 * Publish every skill directory under docs/site/public/.well-known/agent-skills/
 * <name>/, the path the discovery index names. SKILL.md is copied byte for byte
 * (its digest is the index digest), and the files beside it are copied too, so
 * a relative link in SKILL.md (rules/x.md, references/y.md) resolves against
 * the served URL the way it does in the repo. Dotfiles and Python caches are
 * skipped, the same rule scanFolderStructure applies; symlinks are not
 * published. The directory is owned by this function and rebuilt from scratch
 * on every run, so a deleted skill or reference does not linger.
 */
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

function copySkillTree(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const name = entry.name;
    if (name.startsWith('.') || name === '__pycache__' || name.endsWith('.pyc') || name.endsWith('.pyo')) continue;
    const from = path.join(srcDir, name);
    const to = path.join(destDir, name);
    if (entry.isDirectory()) copySkillTree(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function writeAgentSkillArtifacts(skillsDetailed) {
  const root = path.resolve(AGENT_SKILLS_PUBLIC_DIR);
  const wanted = new Map();
  for (const [dirName, skill] of Object.entries(skillsDetailed)) {
    // The name becomes a path segment under public/; refuse anything that is
    // not a plain kebab-case slug so no write can leave the artifact directory.
    if (!SKILL_NAME_RE.test(skill.name)) {
      throw new Error(`agent-skills: refusing unsafe skill name ${JSON.stringify(skill.name)} (src/skills/${dirName})`);
    }
    wanted.set(skill.name, path.join(SKILLS_DIR, dirName));
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  for (const [name, srcDir] of wanted) {
    const dest = path.resolve(root, name);
    if (path.dirname(dest) !== root) {
      throw new Error(`agent-skills: ${name} resolves outside ${root}`);
    }
    copySkillTree(srcDir, dest);
  }
  return wanted.size;
}

/**
 * Read manifest file and return parsed JSON
 */
function readManifest(manifestPath) {
  const content = fs.readFileSync(manifestPath, 'utf-8');
  return JSON.parse(content);
}

/**
 * Get skills list for a manifest
 */
function getManifestSkills(manifest, allSkillNames) {
  if (manifest.skills === 'all') {
    return allSkillNames;
  }
  return manifest.skills || [];
}

/**
 * Get which plugins contain a skill
 */
function getSkillPlugins(skillName, manifestData, allSkillNames) {
  const plugins = [];

  for (const [pluginName, manifest] of Object.entries(manifestData)) {
    const skills = getManifestSkills(manifest, allSkillNames);
    if (skills.includes(skillName)) {
      plugins.push(pluginName);
    }
  }

  return plugins;
}

/**
 * Extract agent metadata from agent .md file
 */
// Display text for the site: the house writing rule has no em dash, en dash or
// prose double hyphen, but skill and agent frontmatter still use them, and the
// library cards print descriptions verbatim (site QA 2026-09-25, item 19). A
// dash between numbers is a range and becomes a hyphen; any other becomes a
// comma. Same rules as undash_line in _build-docs-generate.py.
function displayText(text) {
  // A lone dash is an empty-value placeholder (phase tables): keep it, as a hyphen.
  if (/^\s*[\u2013\u2014]\s*$/.test(String(text))) return '-';
  return String(text)
    .replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, '$1-$2')
    .replace(/\s*[\u2013\u2014]\s*/g, ', ')
    .replace(/\s+-{2}\s+/g, ', ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*,/g, ',');
}

// displayText for a markdown body: fenced code and inline code stay literal,
// everything else is normalized. The skill pages render these headings and
// tables straight from the body (gate sweep 2026-09-25: 20 pages).
function displayMarkdown(md) {
  let inFence = false;
  return String(md).split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return line; }
    if (inFence || !/[\u2013\u2014]/.test(line)) return line;
    // A heading reads as a title, so its dash becomes a colon (as in _build-docs-generate.py).
    if (/^#{1,6}\s/.test(line)) return line.replace(/\s*[\u2013\u2014]\s*/g, ': ');
    return line.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(/\|(\s*)[\u2013\u2014](\s*)(?=\|)/g, '|$1-$2').replace(/[^|]+/g, (cell) => (/[\u2013\u2014]/.test(cell) ? displayText(cell) : cell)))).join('');
  }).join('\n');
}

// displayText on every string in a derived structure (the skill flow graphs).
// A lone dash in a node's `out` is an empty-value placeholder, so it becomes
// empty and the page omits it; as "-" it rendered "-> -" on phases with no
// output. Other keys keep a literal "-" (review, #4452).
function displayDeep(value, key) {
  if (typeof value === 'string') {
    const text = displayText(value);
    return key === 'out' && text === '-' ? '' : text;
  }
  if (Array.isArray(value)) return value.map((item) => displayDeep(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, displayDeep(v, k)]));
  }
  return value;
}

function extractAgentMetadata(agentPath) {
  const content = fs.readFileSync(agentPath, 'utf-8');
  const { frontmatter } = parseYamlFrontmatter(content);

  return {
    name: frontmatter.name || path.basename(agentPath, '.md'),
    description: displayText(frontmatter.description || ''),
    model: frontmatter.model || 'inherit',
    category: frontmatter.category || 'other',
    tools: frontmatter.tools || [],
    skills: frontmatter.skills || [],
    hooks: frontmatter.hooks || [],
    taskTypes: frontmatter.taskTypes || [],
    keywords: frontmatter.keywords || [],
    examplePrompts: frontmatter.examplePrompts || []
  };
}

/**
 * Find related agents that use a skill
 */
function findRelatedAgents(skillName, agentsData) {
  const related = [];

  for (const agent of Object.values(agentsData)) {
    if (agent.skills && agent.skills.includes(skillName)) {
      related.push(agent.name);
    }
  }

  return related;
}

/**
 * Count hooks from hooks.json AND agent/skill frontmatter
 * - hooks.json: { hooks: { PreToolUse: [{matcher, hooks: [...]}], ... } } = global hooks
 * - Agent .md files may have `hooks:` in frontmatter = agent-scoped hooks
 */
function countHooks(agentsData) {
  let globalCount = 0;
  let scopedCount = 0;

  // Count global hooks from hooks.json
  const hooksJsonPath = path.join(HOOKS_DIR, 'hooks.json');
  if (fs.existsSync(hooksJsonPath)) {
    const hooksData = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf-8'));

    if (hooksData.hooks && typeof hooksData.hooks === 'object') {
      for (const eventType of Object.keys(hooksData.hooks)) {
        const matchers = hooksData.hooks[eventType];
        if (Array.isArray(matchers)) {
          for (const matcher of matchers) {
            if (matcher.hooks && Array.isArray(matcher.hooks)) {
              globalCount += matcher.hooks.length;
            }
          }
        }
      }
    }
  }

  // Count agent-scoped hooks from agent frontmatter
  for (const agent of Object.values(agentsData)) {
    if (agent.hooks && Array.isArray(agent.hooks)) {
      scopedCount += agent.hooks.length;
    }
  }

  // Count skill-scoped hook handlers in SKILL.md frontmatter, the rule bin/count-hooks.sh uses
  let skillScopedCount = 0;
  const skillScopedBySkill = {};
  const skillsDir = path.join(PROJECT_ROOT, 'src', 'skills');
  if (fs.existsSync(skillsDir)) {
    for (const skillName of fs.readdirSync(skillsDir)) {
      const skillMd = path.join(skillsDir, skillName, 'SKILL.md');
      if (fs.existsSync(skillMd)) {
        const content = fs.readFileSync(skillMd, 'utf-8');
        const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
        if (fmMatch) {
          const fm = fmMatch[1];
          const hookMatches = fm.match(/^[ \t]*(- )?type: ["']?(command|http)["']?[ \t]*$/gm);
          if (hookMatches) {
            skillScopedCount += hookMatches.length;
            skillScopedBySkill[skillName] = hookMatches.length;
          }
        }
      }
    }
  }

  return {
    global: globalCount,
    agentScoped: scopedCount,
    skillScoped: skillScopedCount,
    skillScopedBySkill,
    scoped: scopedCount + skillScopedCount,
    total: globalCount + scopedCount + skillScopedCount,
  };
}

/**
 * library-data.ts: every skill, agent and hook with the workflow station where it acts, for the home
 * page library. Rules live in scripts/lib/library-stations.js. The hook items are the hooks.json
 * handlers; the skill-scoped handlers stay with their skill (scopedHooks), so
 * counts.hooks + counts.skillScopedHooks + agent-scoped == TOTALS.hooks.
 */
function writeLibraryData(skillsDetailed, agentsData, hookCounts) {
  const hooksJson = JSON.parse(fs.readFileSync(path.join(HOOKS_DIR, 'hooks.json'), 'utf-8'));
  const library = buildLibrary({
    skills: skillsDetailed,
    agents: agentsData,
    hooks: listHooks(hooksJson),
    skillScopedHooks: hookCounts.skillScopedBySkill,
  });
  if (library.counts.hooks !== hookCounts.global) {
    throw new Error(`library-data: ${library.counts.hooks} hook items but ${hookCounts.global} hooks.json handlers`);
  }
  const content = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'export type LibraryStationKey = "ask" | "plan" | "build" | "guard" | "check" | "ship" | "remember";',
    'export type LibraryStation = { key: LibraryStationKey; label: string; line: string; skills: number; agents: number; hooks: number };',
    'export type LibraryItem =',
    '  | { id: string; kind: "skill"; name: string; station: LibraryStationKey; description: string; command: boolean; scopedHooks: number }',
    '  | { id: string; kind: "agent"; name: string; station: LibraryStationKey; description: string; keywords: string[]; model: string | null }',
    '  | { id: string; kind: "hook"; name: string; station: LibraryStationKey; event: string; matcher: string; script: string };',
    'export type LibraryCounts = { items: number; skills: number; agents: number; hooks: number; skillScopedHooks: number; skillsWithHooks: number };',
    '// What each host ships, read from the pack manifests (scripts/lib/library-hosts.js). A null set means',
    '// "not verified". "partial" hooks: a measured subset runs (Devin fires 9 of 31 hook events).',
    'export type LibraryHostSets = { skills: string[] | "all" | null; agents: string[] | "all" | null; roles?: string[]; hooks: "claude" | "partial" | "none" | "unknown" };',
    '',
    `export const LIBRARY_HOSTS: Record<"claude" | "cursor" | "codex" | "devin" | "opencode" | "muse" | "pi" | "agy", LibraryHostSets> = ${JSON.stringify(buildLibraryHosts(PROJECT_ROOT), null, 2)};`,
    '',
    `export const LIBRARY_STATIONS: LibraryStation[] = ${JSON.stringify(library.stations, null, 2)};`,
    '',
    `export const LIBRARY_COUNTS: LibraryCounts = ${JSON.stringify(library.counts, null, 2)};`,
    '',
    `export const LIBRARY_ITEMS: LibraryItem[] = ${JSON.stringify(library.items, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'library-data.ts'), content);
  return library.counts;
}

/**
 * Generate skillsSummary by grouping skills by tags
 */
function generateSkillsSummary(skillsDetailed, manifestData, allSkillNames) {
  // Define category mappings based on common tags
  const categoryMappings = {
    workflows: ['workflow', 'implement', 'verify', 'commit'],
    memory: ['memory', 'knowledge-graph', 'mem0'],
    product: ['product', 'strategy', 'business', 'requirements', 'prioritization', 'okr', 'kpi'],
    git: ['git', 'pr', 'github', 'version-control'],
    video: ['video', 'demo', 'remotion', 'vhs', 'manim'],
    accessibility: ['accessibility', 'a11y', 'wcag', 'aria'],
    devops: ['devops', 'ci-cd', 'deployment', 'kubernetes', 'terraform', 'monitoring'],
    testing: ['testing', 'test', 'e2e', 'unit-test', 'integration'],
    security: ['security', 'owasp', 'auth', 'vulnerability'],
    python: ['python', 'fastapi', 'sqlalchemy', 'celery', 'pytest', 'asyncio'],
    react: ['react', 'typescript', 'frontend', 'tanstack', 'zustand'],
    llm: ['llm', 'openai', 'anthropic', 'prompt', 'function-calling', 'streaming'],
    rag: ['rag', 'embeddings', 'vector', 'retrieval', 'pgvector', 'chunking'],
    backend: ['backend', 'api', 'architecture', 'cqrs', 'event-sourcing', 'ddd', 'microservice']
  };

  const summary = {
    ork: {}
  };

  // Get skills for the single plugin
  const orkManifest = manifestData['ork'];
  const orkSkills = orkManifest ? getManifestSkills(orkManifest, allSkillNames) : [];

  // Categorize ork skills
  for (const [category, keywords] of Object.entries(categoryMappings)) {
    const matchingSkills = orkSkills.filter(skillName => {
      const skill = skillsDetailed[skillName];
      if (!skill) return false;
      const tags = skill.tags || [];
      const name = skillName.toLowerCase();
      return keywords.some(kw =>
        tags.some(t => t.toLowerCase().includes(kw)) ||
        name.includes(kw)
      );
    });

    if (matchingSkills.length > 0) {
      // Take top 8 representative skills per category
      summary.ork[category] = matchingSkills.slice(0, 8);
    }
  }

  return summary;
}

/**
 * Generate the full data.js content
 */
function generateDataJs(data) {
  const {
    version,
    totals,
    plugins,
    agents,
    categories,
    skillsSummary,
    compositions,
    skillsDetailed
  } = data;

  // Build JS content with proper formatting
  let js = `/**
 * OrchestKit Shared Data Layer
 * Single source of truth for all playground pages.
 * Uses window global (not ES modules) for file:// protocol compatibility.
 *
 * AUTO-GENERATED by scripts/generate-docs-data.js
 * DO NOT EDIT MANUALLY - your changes will be overwritten.
 *
 * Updated for v${version} two-tier plugin architecture.
 */
window.ORCHESTKIT_DATA = {
  version: "${version}",

  // Totals for the full ork plugin (superset) - AUTO-GENERATED
  totals: ${JSON.stringify(totals, null, 4).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')},

  // Navigation pages for index
  pages: [
    { id: "wizard", label: "Setup Wizard", href: "setup-wizard.html", icon: "&#x2728;", description: "Interactive plugin recommendation wizard" },
    { id: "explorer", label: "Marketplace Explorer", href: "marketplace-explorer.html", icon: "&#x1f50d;", description: "Browse all plugins and agents" },
    { id: "gallery", label: "Demo Gallery", href: "demo-gallery.html", icon: "&#x1f3ac;", description: "Browse skill demo videos and compositions" }
  ],

  plugins: ${JSON.stringify(plugins, null, 4).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')},

  agents: ${JSON.stringify(agents, null, 4).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')},

  categories: ${JSON.stringify(categories, null, 4).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')},

  // Skills summary for the two-tier system - AUTO-GENERATED from skill tags
  skillsSummary: ${JSON.stringify(skillsSummary, null, 4).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')},

  // Demo compositions (updated plugin references)
  compositions: ${JSON.stringify(compositions, null, 4).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')},

  // Detailed skill metadata - AUTO-GENERATED from src/skills/*/SKILL.md
  skillsDetailed: ${JSON.stringify(skillsDetailed, null, 2).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n')}
};
`;

  return js;
}

/**
 * Generate barrel TypeScript module for backward compatibility.
 * Re-exports from split generated modules.
 */
function generateBarrelModule() {
  return [
    '// AUTO-GENERATED barrel — re-exports from split modules for backward compatibility.',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '// Run: npm run build (or node scripts/generate-docs-data.js)',
    '//',
    '// For new code, import directly from @/lib/generated/* for better tree-shaking.',
    '',
    'export type { SkillDetail, SkillMeta, Plugin, AgentSummary, Composition, CategoryMeta, Totals } from "./generated/types";',
    '',
    'export { TOTALS, AGENTS, CATEGORIES, SKILLS_SUMMARY } from "./generated/shared-data";',
    'export { PLUGINS } from "./generated/plugins-data";',
    'export { COMPOSITIONS } from "./generated/compositions-data";',
    '',
    '// Full SKILLS with content — backward compat merge of meta + content',
    'import { SKILLS as SKILLS_META } from "./generated/skills-data";',
    'import { SKILL_CONTENT } from "./generated/skill-content-data";',
    'import type { SkillDetail } from "./generated/types";',
    '',
    'export const SKILLS: Record<string, SkillDetail> = Object.fromEntries(',
    '  Object.entries(SKILLS_META).map(([key, meta]) => [',
    '    key,',
    '    { ...meta, ...(SKILL_CONTENT[key] ?? { content: "", contentTruncated: false }) },',
    '  ]),',
    ');',
    '',
  ].join('\n');
}

/**
 * Generate split TypeScript modules for Fumadocs site
 * Outputs to docs/site/lib/generated/ for tree-shaking
 */
function generateSplitModules(data) {
  const { totals, plugins, agents, agentsData, categories, compositions, skillsDetailed, skillsSummary } = data;

  // Ensure output dir exists
  if (!fs.existsSync(TS_OUTPUT_DIR)) {
    fs.mkdirSync(TS_OUTPUT_DIR, { recursive: true });
  }

  // 1. types.ts — All interfaces
  const typesContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'export interface SkillDetail {',
    '  name: string;',
    '  description: string;',
    '  version: string;',
    '  sha256: string;',
    '  author: string;',
    '  tags: string[];',
    '  userInvocable: boolean;',
    '  context: string;',
    '  allowedTools: string[];',
    '  skills: string[];',
    '  complexity: string;',
    '  agent: string | null;',
    '  structure: Record<string, string[]>;',
    '  content: string;',
    '  contentTruncated: boolean;',
    '  plugins: string[];',
    '  relatedAgents: string[];',
    '}',
    '',
    '/** One step in a derived skill flow. `out` is only known for table-tier flows. */',
    'export interface SkillFlowNode {',
    '  num: string;',
    '  label: string;',
    '  does: string;',
    '  out: string | null;',
    '  tag: "optional" | null;',
    '}',
    '',
    'export interface SkillFlowLane {',
    '  id: "pre" | "core" | "emit" | "map";',
    '  label: string;',
    '  nodes: SkillFlowNode[];',
    '}',
    '',
    '/** Derived from SKILL.md. See extractSkillFlow in generate-docs-data.js. */',
    'export interface SkillFlow {',
    '  tier: "table" | "headings" | "sections";',
    '  lanes: SkillFlowLane[];',
    '}',
    '',
    '/** Skill metadata without content fields — used by skill-browser */  ',
    'export type SkillMeta = Omit<SkillDetail, "content" | "contentTruncated">;',
    '',
    'export interface SkillGraphNode {',
    '  id: string;',
    '  label: string;',
    '  type: "command" | "reference";',
    '  complexity: string;',
    '  category: string;',
    '  hasDeps: boolean;',
    '  depCount: number;',
    '  usedByCount: number;',
    '}',
    '',
    'export interface SkillGraphEdge {',
    '  source: string;',
    '  target: string;',
    '}',
    '',
    'export interface Plugin {',
    '  name: string;',
    '  description: string;',
    '  fullDescription: string;',
    '  category: string;',
    '  version: string;',
    '  skillCount: number;',
    '  agentCount: number;',
    '  hooks: number;',
    '  commandCount: number;',
    '  color: string;',
    '  required: boolean;',
    '  recommended: boolean;',
    '  skills: string[];',
    '  agents: string[];',
    '  commands: string[];',
    '}',
    '',
    'export interface AgentSummary {',
    '  name: string;',
    '  description: string;',
    '  plugins: string[];',
    '  model: string;',
    '  category: string;',
    '}',
    '',
    'export interface Composition {',
    '  id: string;',
    '  skill: string;',
    '  command: string;',
    '  hook: string;',
    '  style: string;',
    '  format: string;',
    '  width: number;',
    '  height: number;',
    '  fps: number;',
    '  durationSeconds: number;',
    '  folder: string;',
    '  category: string;',
    '  primaryColor: string;',
    '  relatedPlugin: string;',
    '  tags: string[];',
    '  thumbnailCdn?: string;',
    '  videoCdn?: string;',
    '}',
    '',
    'export interface CategoryMeta {',
    '  color: string;',
    '  label: string;',
    '}',
    '',
    'export interface Totals {',
    '  plugins: number;',
    '  skills: number;',
    '  agents: number;',
    '  hooks: number;',
    '  commands: number;',
    '  compositions: number;',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'types.ts'), typesContent);

  // 2. shared-data.ts — TOTALS, CATEGORIES, AGENTS, SKILLS_SUMMARY
  const sharedContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'import type { Totals, AgentSummary, CategoryMeta } from "./types";',
    '',
    `export const TOTALS: Totals = ${JSON.stringify(totals, null, 2)};`,
    '',
    `// Extracted from src/hooks/src/lib/cc-version-matrix.ts`,
    `export const MIN_CC_VERSION = ${JSON.stringify(getMinCcVersion())};`,
    '',
    `export const AGENTS: AgentSummary[] = ${JSON.stringify(agents, null, 2)};`,
    '',
    `export const CATEGORIES: Record<string, CategoryMeta> = ${JSON.stringify(categories, null, 2)};`,
    '',
    `export const SKILLS_SUMMARY = ${JSON.stringify(skillsSummary, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'shared-data.ts'), sharedContent);

  // 3. plugins-data.ts — PLUGINS
  // Serialize, then tag EVERY plugin's version line so release-please bumps each
  // in place. Tagging only the first one left the second plugin behind on the 10.13.0
  // release PR and failed its build on drift (#5218).
  const pluginsJson = tagPluginVersions(JSON.stringify(plugins, null, 2));
  const pluginsContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'import type { Plugin } from "./types";',
    '',
    `export const PLUGINS: Plugin[] = ${pluginsJson};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'plugins-data.ts'), pluginsContent);

  // 4. compositions-data.ts — COMPOSITIONS
  const compositionsContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'import type { Composition } from "./types";',
    '',
    `export const COMPOSITIONS: Composition[] = ${JSON.stringify(compositions, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'compositions-data.ts'), compositionsContent);

  // 5. skills-data.ts — SKILLS (metadata only, no content/contentTruncated)
  const skillsMeta = {};
  for (const [key, skill] of Object.entries(skillsDetailed)) {
    const { content, contentTruncated, flow, ...meta } = skill;
    skillsMeta[key] = meta;
  }
  const skillsContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'import type { SkillMeta } from "./types";',
    '',
    `export const SKILLS: Record<string, SkillMeta> = ${JSON.stringify(skillsMeta, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'skills-data.ts'), skillsContent);

  // 6. skill-content-data.ts — SKILL_CONTENT (content + contentTruncated only)
  const skillContentMap = {};
  for (const [key, skill] of Object.entries(skillsDetailed)) {
    skillContentMap[key] = { content: skill.content, contentTruncated: skill.contentTruncated };
  }
  const skillContentContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '// Only import this module when skill content is actually needed (on-demand).',
    '',
    `export const SKILL_CONTENT: Record<string, { content: string; contentTruncated: boolean }> = ${JSON.stringify(skillContentMap, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'skill-content-data.ts'), skillContentContent);

  // 6b. skill-flows-data.ts: SKILL_FLOWS (derived pipeline per skill, #flow-viz)
  const skillFlows = {};
  for (const [key, skill] of Object.entries(skillsDetailed)) {
    if (skill.flow) skillFlows[key] = skill.flow;
  }
  const flowTierCounts = Object.values(skillFlows).reduce((acc, f) => {
    acc[f.tier] = (acc[f.tier] || 0) + 1;
    return acc;
  }, {});
  const skillFlowsContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '//',
    '// Flow graphs derived from each SKILL.md. Tiers:',
    '//   table    : parsed from a | Phase | Activities | Output | table',
    '//   headings : parsed from ## STEP n: / ## Phase n: headings',
    '//   sections : no pipeline; a capability map of ## sections',
    '',
    'import type { SkillFlow } from "./types";',
    '',
    `export const SKILL_FLOWS: Record<string, SkillFlow> = ${JSON.stringify(skillFlows, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'skill-flows-data.ts'), skillFlowsContent);
  console.log(
    `${GREEN}    skill-flows-data.ts: ${Object.keys(skillFlows).length} flows ` +
    `(table ${flowTierCounts.table || 0}, headings ${flowTierCounts.headings || 0}, ` +
    `sections ${flowTierCounts.sections || 0}, none ${Object.keys(skillsDetailed).length - Object.keys(skillFlows).length})${NC}`,
  );

  // 7. skill-graph-data.ts — Dependency graph nodes and edges (#1084)
  const categoryMap = {
    backend: ['rest', 'fastapi', 'database', 'sqlalchemy', 'postgresql', 'graphql', 'asyncio', 'python', 'api-design', 'domain-driven-design'],
    frontend: ['react', 'ui', 'component', 'design-tokens', 'css', 'animation', 'responsive', 'storybook', 'zustand', 'figma', 'vite'],
    testing: ['testing', 'unit', 'integration', 'e2e', 'playwright', 'vitest', 'jest', 'pytest', 'coverage', 'mocking'],
    security: ['security', 'owasp', 'authentication', 'pii', 'vulnerability', 'audit'],
    'ai-llm': ['llm', 'rag', 'mcp', 'embedding', 'vector', 'langgraph', 'multimodal', 'function-calling', 'streaming', 'prompt'],
    devops: ['devops', 'ci-cd', 'docker', 'kubernetes', 'terraform', 'monitoring', 'observability', 'deployment'],
    product: ['prd', 'product', 'roi', 'persona', 'market', 'competitive', 'okr', 'prioritization', 'user-research'],
  };
  function detectCategory(skill) {
    const tags = new Set((skill.tags || []).map(t => t.toLowerCase()));
    for (const [cat, keywords] of Object.entries(categoryMap)) {
      if (keywords.some(kw => tags.has(kw))) return cat;
    }
    if (skill.userInvocable) return 'workflow';
    return 'other';
  }

  // Build usedBy counts
  const usedByCounts = {};
  for (const [, skill] of Object.entries(skillsDetailed)) {
    for (const dep of (skill.skills || [])) {
      usedByCounts[dep] = (usedByCounts[dep] || 0) + 1;
    }
  }

  const graphNodes = [];
  const graphEdges = [];
  for (const [key, skill] of Object.entries(skillsDetailed)) {
    graphNodes.push({
      id: key,
      label: slugLabel(key),
      type: skill.userInvocable ? 'command' : 'reference',
      complexity: skill.complexity || 'low',
      category: detectCategory(skill),
      hasDeps: (skill.skills || []).length > 0,
      depCount: (skill.skills || []).length,
      usedByCount: usedByCounts[key] || 0,
    });
    for (const dep of (skill.skills || [])) {
      graphEdges.push({ source: key, target: dep });
    }
  }

  const graphContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '',
    'import type { SkillGraphNode, SkillGraphEdge } from "./types";',
    '',
    `export const GRAPH_NODES: SkillGraphNode[] = ${JSON.stringify(graphNodes, null, 2)};`,
    '',
    `export const GRAPH_EDGES: SkillGraphEdge[] = ${JSON.stringify(graphEdges, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'skill-graph-data.ts'), graphContent);

  // 8. agents-data.ts — Full agent taxonomy for the interactive agent-selector
  // Map raw frontmatter categories to UI taxonomy categories
  const categoryMapping = {
    backend: 'backend',
    frontend: 'frontend',
    security: 'security',
    testing: 'testing',
    quality: 'quality',
    devops: 'devops',
    ai: 'ai',
    llm: 'ai',
    product: 'product',
    research: 'research',
    design: 'frontend',
    git: 'other',
    data: 'ai',
    development: 'other',
  };
  const agentDetailEntries = Object.entries(agentsData)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, agent]) => ({
      id,
      name: slugLabel(id),
      description: agent.description,
      category: categoryMapping[agent.category] || 'other',
      model: agent.model,
      taskTypes: agent.taskTypes,
      keywords: agent.keywords,
      skills: agent.skills,
      examplePrompts: agent.examplePrompts.slice(0, 2)
    }));

  const agentsDataContent = [
    '// AUTO-GENERATED by scripts/generate-docs-data.js',
    '// DO NOT EDIT MANUALLY — your changes will be overwritten.',
    '// Source of truth: src/agents/*.md frontmatter (taskTypes, keywords, examplePrompts)',
    '',
    'import { CATEGORY_COLORS } from "@/lib/category-colors";',
    '',
    'export type TaskType =',
    '  | "build"',
    '  | "review"',
    '  | "debug"',
    '  | "test"',
    '  | "deploy"',
    '  | "design"',
    '  | "research"',
    '  | "document"',
    '  | "optimize"',
    '  | "secure"',
    '  | "plan";',
    '',
    'export type Category =',
    '  | "backend"',
    '  | "frontend"',
    '  | "security"',
    '  | "quality"',
    '  | "testing"',
    '  | "devops"',
    '  | "ai"',
    '  | "product"',
    '  | "research"',
    '  | "other";',
    '',
    'export interface Agent {',
    '  id: string;',
    '  name: string;',
    '  description: string;',
    '  category: Category;',
    `  model: ${modelShortNames.map(m => JSON.stringify(m)).join(' | ')};`,
    '  taskTypes: TaskType[];',
    '  keywords: string[];',
    '  skills: string[];',
    '  examplePrompts: [string, string];',
    '}',
    '',
    'export const CATEGORY_META: Record<',
    '  Category,',
    '  { label: string; color: string; bg: string; border: string; dot: string }',
    '> = {',
    '  backend: {',
    '    label: "Backend",',
    '    ...CATEGORY_COLORS.backend,',
    '    border: "border-l-amber-400 dark:border-l-amber-500",',
    '    dot: "bg-amber-500",',
    '  },',
    '  frontend: {',
    '    label: "Frontend",',
    '    ...CATEGORY_COLORS.frontend,',
    '    border: "border-l-blue-400 dark:border-l-blue-500",',
    '    dot: "bg-blue-500",',
    '  },',
    '  security: {',
    '    label: "Security",',
    '    ...CATEGORY_COLORS.security,',
    '    border: "border-l-red-400 dark:border-l-red-500",',
    '    dot: "bg-red-500",',
    '  },',
    '  quality: {',
    '    label: "Quality",',
    '    ...CATEGORY_COLORS.quality,',
    '    border: "border-l-sky-400 dark:border-l-sky-500",',
    '    dot: "bg-sky-500",',
    '  },',
    '  testing: {',
    '    label: "Testing",',
    '    ...CATEGORY_COLORS.testing,',
    '    border: "border-l-sky-400 dark:border-l-sky-500",',
    '    dot: "bg-sky-500",',
    '  },',
    '  devops: {',
    '    label: "DevOps",',
    '    ...CATEGORY_COLORS.devops,',
    '    border: "border-l-orange-400 dark:border-l-orange-500",',
    '    dot: "bg-orange-500",',
    '  },',
    '  ai: {',
    '    label: "AI / LLM",',
    '    ...CATEGORY_COLORS.ai,',
    '    border: "border-l-cyan-400 dark:border-l-cyan-500",',
    '    dot: "bg-cyan-500",',
    '  },',
    '  product: {',
    '    label: "Product",',
    '    ...CATEGORY_COLORS.product,',
    '    border: "border-l-pink-400 dark:border-l-pink-500",',
    '    dot: "bg-pink-500",',
    '  },',
    '  research: {',
    '    label: "Research",',
    '    ...CATEGORY_COLORS.research,',
    '    border: "border-l-teal-400 dark:border-l-teal-500",',
    '    dot: "bg-teal-500",',
    '  },',
    '  other: {',
    '    label: "Other",',
    '    ...CATEGORY_COLORS.other,',
    '    border: "border-l-slate-400 dark:border-l-slate-500",',
    '    dot: "bg-slate-400",',
    '  },',
    '};',
    '',
    'export const TASK_TYPE_META: Record<',
    '  TaskType,',
    '  { label: string; icon: string }',
    '> = {',
    '  build: { label: "Build", icon: "hammer" },',
    '  review: { label: "Review", icon: "eye" },',
    '  debug: { label: "Debug", icon: "bug" },',
    '  test: { label: "Test", icon: "flask" },',
    '  deploy: { label: "Deploy", icon: "rocket" },',
    '  design: { label: "Design", icon: "compass" },',
    '  research: { label: "Research", icon: "search" },',
    '  document: { label: "Document", icon: "file-text" },',
    '  optimize: { label: "Optimize", icon: "gauge" },',
    '  secure: { label: "Secure", icon: "shield" },',
    '  plan: { label: "Plan", icon: "list" },',
    '};',
    '',
    'export interface Scenario {',
    '  id: string;',
    '  label: string;',
    '  description: string;',
    '  categories: Category[];',
    '  taskTypes: TaskType[];',
    '  agentIds?: string[];',
    '}',
    '',
    'export const SCENARIOS: Scenario[] = [',
    '  {',
    '    id: "rest-api",',
    '    label: "REST API",',
    '    description: "Build a backend API with FastAPI or Express",',
    '    categories: ["backend"],',
    '    taskTypes: ["build"],',
    '  },',
    '  {',
    '    id: "react-dashboard",',
    '    label: "React Dashboard",',
    '    description: "Build a frontend UI with React and Next.js",',
    '    categories: ["frontend"],',
    '    taskTypes: ["build"],',
    '  },',
    '  {',
    '    id: "rag-pipeline",',
    '    label: "RAG Pipeline",',
    '    description: "Build an AI pipeline with LangGraph and embeddings",',
    '    categories: ["ai"],',
    '    taskTypes: ["build", "design"],',
    '  },',
    '  {',
    '    id: "security-audit",',
    '    label: "Security Audit",',
    '    description: "Audit code for OWASP, CVEs, and LLM safety",',
    '    categories: ["security"],',
    '    taskTypes: ["secure", "review"],',
    '  },',
    '  {',
    '    id: "devops-pipeline",',
    '    label: "DevOps Pipeline",',
    '    description: "Set up CI/CD, monitoring, and infrastructure",',
    '    categories: ["devops"],',
    '    taskTypes: ["deploy"],',
    '  },',
    '  {',
    '    id: "product-planning",',
    '    label: "Product Planning",',
    '    description: "PRDs, prioritization, business cases, and OKRs",',
    '    categories: ["product"],',
    '    taskTypes: ["plan", "research"],',
    '  },',
    '];',
    '',
    `export const AGENTS: Agent[] = ${JSON.stringify(agentDetailEntries, null, 2)};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(TS_OUTPUT_DIR, 'agents-data.ts'), agentsDataContent);

  console.log(`${GREEN}  Split modules written to ${TS_OUTPUT_DIR}/${NC}`);
  console.log(`${GREEN}    types.ts, shared-data.ts, plugins-data.ts, compositions-data.ts, skills-data.ts, skill-content-data.ts, skill-graph-data.ts, agents-data.ts${NC}`);
}

/**
 * Main generator function
 */
function generate() {
  console.log(`${CYAN}============================================================${NC}`);
  console.log(`${CYAN}        OrchestKit Playground Data Generator${NC}`);
  console.log(`${CYAN}        FULLY DYNAMIC - All data from source${NC}`);
  console.log(`${CYAN}============================================================${NC}`);
  console.log('');

  // Step 1: Read all manifests
  console.log(`${CYAN}[1/6] Reading manifests...${NC}`);
  const manifestData = {};
  const manifestFiles = fs.readdirSync(MANIFESTS_DIR)
    .filter(f => f.endsWith('.json'));

  for (const file of manifestFiles) {
    const pluginName = path.basename(file, '.json');
    const manifestPath = path.join(MANIFESTS_DIR, file);
    manifestData[pluginName] = readManifest(manifestPath);
  }
  console.log(`${GREEN}  Found ${manifestFiles.length} manifests${NC}`);

  // Step 2: Get all skill names
  console.log(`${CYAN}[2/6] Scanning skills directory...${NC}`);
  // Only count directories containing a SKILL.md file — this excludes rules-only
  // shared dirs like `src/shared/` (referenced by multiple skills but not
  // a skill itself). Previously counted raw directories which over-counted by 1.
  const allSkillNames = fs.readdirSync(SKILLS_DIR)
    .filter(d => {
      const skillPath = path.join(SKILLS_DIR, d);
      if (d.startsWith('.')) return false;
      if (!fs.statSync(skillPath).isDirectory()) return false;
      return fs.existsSync(path.join(skillPath, 'SKILL.md'));
    })
    .sort();
  console.log(`${GREEN}  Found ${allSkillNames.length} skills${NC}`);

  // Step 3: Read agent metadata
  console.log(`${CYAN}[3/6] Reading agents...${NC}`);
  const agentsData = {};
  const agentFiles = fs.readdirSync(AGENTS_DIR)
    .filter(f => f.endsWith('.md'))
    .filter(f => !['README.md', 'INDEX.md', 'CONTRIBUTING.md'].includes(f));

  for (const file of agentFiles) {
    const agentPath = path.join(AGENTS_DIR, file);
    const agentName = path.basename(file, '.md');
    agentsData[agentName] = extractAgentMetadata(agentPath);
  }
  console.log(`${GREEN}  Found ${agentFiles.length} agents${NC}`);

  // Step 4: Extract detailed skill metadata
  console.log(`${CYAN}[4/6] Extracting skill metadata...${NC}`);
  const skillsDetailed = {};
  let userInvocableCount = 0;

  for (const skillName of allSkillNames) {
    const skillPath = path.join(SKILLS_DIR, skillName);
    const metadata = extractSkillMetadata(skillName, skillPath);

    if (metadata) {
      // Add plugin information
      metadata.plugins = getSkillPlugins(skillName, manifestData, allSkillNames);
      // Add related agents
      metadata.relatedAgents = findRelatedAgents(skillName, agentsData);
      skillsDetailed[skillName] = metadata;

      if (metadata.userInvocable) {
        userInvocableCount++;
      }
    }
  }
  console.log(`${GREEN}  Processed ${Object.keys(skillsDetailed).length} skills (${userInvocableCount} user-invocable)${NC}`);
  const published = writeAgentSkillArtifacts(skillsDetailed);
  console.log(`${GREEN}  Published ${published} skill directories for the agent-skills index${NC}`);

  // Step 5: Count hooks
  console.log(`${CYAN}[5/6] Counting hooks...${NC}`);
  const hookCounts = countHooks(agentsData);
  console.log(`${GREEN}  Found ${hookCounts.total} hooks (${hookCounts.global} global + ${hookCounts.scoped} scoped)${NC}`);

  // Step 6: Generate data structure
  console.log(`${CYAN}[6/6] Generating data.js...${NC}`);

  // Calculate plugin skill counts from manifest
  const orkSkills = getManifestSkills(manifestData['ork'], allSkillNames);

  // Build totals
  const totals = {
    plugins: 1,
    skills: allSkillNames.length,
    agents: agentFiles.length,
    hooks: hookCounts.total,
    commands: userInvocableCount,
    compositions: 11  // Static - demo compositions (Configure, DemoProducer and Explore left with their skills, 2026-12-11)
  };

  // Build plugins array with dynamic skillCounts
  const plugins = [
    {
      name: "ork",
      description: `The complete AI development toolkit — ${orkSkills.length} skills, ${agentFiles.length} agents, ${hookCounts.total} hooks.`,
      fullDescription: "The complete OrchestKit toolkit. Includes all workflow skills (implement, verify, review-pr, commit), all memory skills (remember, memory, mem0, fabric), product/UX skills, accessibility, specialized patterns for Python (FastAPI, SQLAlchemy, Celery), React (RSC, TanStack, Zustand), LLM integration, RAG retrieval, and all specialized agents.",
      category: "development",
      version: manifestData['ork'].version || "7.0.0",
      skillCount: orkSkills.length,
      agentCount: agentFiles.length,
      hooks: hookCounts.total,
      commandCount: userInvocableCount,
      color: "#06b6d4",
      required: false,
      recommended: true,
      skills: orkSkills.slice(0, 24),  // Sample for display
      agents: Object.keys(agentsData).sort(),
      commands: Object.entries(skillsDetailed)
        .filter(([_, s]) => s.userInvocable)
        .map(([name]) => name)
        .filter(name => orkSkills.includes(name))
        .sort()
    }
  ];
  // Build agents array for display (category read from frontmatter)
  const agents = Object.entries(agentsData).map(([name, data]) => {
    // Determine which plugins contain this agent
    const plugins = [];
    for (const [pluginName, manifest] of Object.entries(manifestData)) {
      const agentList = manifest.agents === 'all'
        ? Object.keys(agentsData)
        : (manifest.agents || []);
      if (agentList.includes(name)) {
        plugins.push(pluginName);
      }
    }
    return {
      name,
      description: data.description,
      plugins: plugins.sort(),
      model: data.model,
      category: data.category
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  // Static categories definition
  const categories = {
    development: { color: "#8b5cf6", label: "Development" },
    ai: { color: "#06b6d4", label: "AI" },
    backend: { color: "#f59e0b", label: "Backend" },
    frontend: { color: "#ec4899", label: "Frontend" },
    testing: { color: "#0ea5e9", label: "Testing" },
    security: { color: "#ef4444", label: "Security" },
    devops: { color: "#f97316", label: "DevOps" },
    product: { color: "#a855f7", label: "Product" },
    data: { color: "#6366f1", label: "Data" },
    research: { color: "#14b8a6", label: "Research" }
  };

  // Generate skills summary dynamically
  const skillsSummary = generateSkillsSummary(skillsDetailed, manifestData, allSkillNames);

  // Static compositions (demo gallery items)
  const compositions = [
    { id: "Implement", skill: "implement", command: "/ork:implement", hook: "Add auth in seconds, not hours", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Core-Skills", category: "core", primaryColor: "#8b5cf6", relatedPlugin: "ork", tags: ["core","landscape","tri-terminal"] },
    { id: "Verify", skill: "verify", command: "/ork:verify", hook: "6 agents validate your feature", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Core-Skills", category: "core", primaryColor: "#22c55e", relatedPlugin: "ork", tags: ["core","landscape","tri-terminal"] },
    { id: "Commit", skill: "commit", command: "/ork:commit", hook: "Conventional commits in seconds", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Core-Skills", category: "core", primaryColor: "#06b6d4", relatedPlugin: "ork", tags: ["core","landscape","tri-terminal"] },
    { id: "Remember", skill: "remember", command: "/ork:memory remember", hook: "Build your team's knowledge base", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Memory-Skills", category: "memory", primaryColor: "#8b5cf6", relatedPlugin: "ork", tags: ["memory","landscape","tri-terminal"] },
    { id: "Memory", skill: "memory", command: "/ork:memory", hook: "Search, load, sync, visualize your knowledge", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Memory-Skills", category: "memory", primaryColor: "#06b6d4", relatedPlugin: "ork", tags: ["memory","landscape","tri-terminal"] },
    { id: "ReviewPR", skill: "review-pr", command: "/ork:review-pr", hook: "Expert PR review in minutes", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Review-Skills", category: "review", primaryColor: "#f97316", relatedPlugin: "ork", tags: ["review","landscape","tri-terminal"] },
    { id: "CreatePR", skill: "create-pr", command: "/ork:create-pr", hook: "PRs that pass review the first time", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Review-Skills", category: "review", primaryColor: "#22c55e", relatedPlugin: "ork", tags: ["review","landscape","tri-terminal"] },
    { id: "FixIssue", skill: "fix-issue", command: "/ork:fix-issue", hook: "From bug report to merged fix in minutes", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/Review-Skills", category: "review", primaryColor: "#ef4444", relatedPlugin: "ork", tags: ["review","landscape","tri-terminal"] },
    { id: "Doctor", skill: "doctor", command: "/ork:doctor", hook: "Health diagnostics for OrchestKit systems", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/DevOps-Skills", category: "devops", primaryColor: "#ef4444", relatedPlugin: "ork", tags: ["devops","landscape","tri-terminal"] },
    { id: "Brainstorm", skill: "brainstorm", command: "/ork:brainstorm", hook: "Generate ideas in parallel. 4 specialists.", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/AI-Skills", category: "ai", primaryColor: "#f59e0b", relatedPlugin: "ork", tags: ["ai","landscape","tri-terminal"] },
    { id: "Assess", skill: "assess", command: "/ork:assess", hook: "Evaluate quality across 6 dimensions", style: "TriTerminalRace", format: "landscape", width: 1920, height: 1080, fps: 30, durationSeconds: 20, folder: "Production/Landscape-16x9/AI-Skills", category: "ai", primaryColor: "#22c55e", relatedPlugin: "ork", tags: ["ai","landscape","tri-terminal"] },
  ];

  // Merge CDN URLs. Source priority:
  //   1. orchestkit-demos/out/cdn-urls.json (when the demos repo is cloned alongside)
  //   2. existing values in the previous compositions-data.ts (idempotency fallback)
  //
  // The fallback keeps the build idempotent: rebuilding without the demos repo
  // present (CI, fresh clones, contributors without media access) preserves CDN
  // values that were committed by previous runs that DID have the demos repo.
  // Without this, every re-build strips CDN URLs and the CDN-pipeline test fails.
  const cdnUrlsPath = path.join(PROJECT_ROOT, 'orchestkit-demos', 'out', 'cdn-urls.json');
  const existingCompPath = path.join(PROJECT_ROOT, 'docs', 'site', 'lib', 'generated', 'compositions-data.ts');

  function loadExistingCdnValues() {
    if (!fs.existsSync(existingCompPath)) return {};
    try {
      const text = fs.readFileSync(existingCompPath, 'utf-8');
      const m = text.match(/export const COMPOSITIONS[\s\S]*?= (\[[\s\S]*?\]);/);
      if (!m) return {};
      // eslint-disable-next-line no-eval
      const arr = eval(m[1]);
      const map = {};
      for (const c of arr) {
        if (c && c.id && (c.thumbnailCdn || c.videoCdn)) {
          map[c.id] = { thumbnailCdn: c.thumbnailCdn, videoCdn: c.videoCdn };
        }
      }
      return map;
    } catch {
      return {};
    }
  }

  if (fs.existsSync(cdnUrlsPath)) {
    try {
      const cdnUrls = JSON.parse(fs.readFileSync(cdnUrlsPath, 'utf-8'));
      for (const comp of compositions) {
        const cdn = cdnUrls[comp.id];
        if (cdn) {
          if (cdn.thumbnailCdn) comp.thumbnailCdn = cdn.thumbnailCdn;
          if (cdn.videoCdn) comp.videoCdn = cdn.videoCdn;
        }
      }
      const videoCount = compositions.filter(c => c.videoCdn).length;
      const thumbCount = compositions.filter(c => c.thumbnailCdn).length;
      console.log(`${GREEN}  CDN URLs merged from cdn-urls.json: ${thumbCount} thumbnails, ${videoCount} videos${NC}`);
    } catch (err) {
      console.log(`${YELLOW}  Warning: Could not parse cdn-urls.json: ${err.message}${NC}`);
    }
  } else {
    const existing = loadExistingCdnValues();
    let preserved = 0;
    for (const comp of compositions) {
      const prior = existing[comp.id];
      if (prior) {
        if (prior.thumbnailCdn) { comp.thumbnailCdn = prior.thumbnailCdn; preserved++; }
        if (prior.videoCdn) comp.videoCdn = prior.videoCdn;
      }
    }
    if (preserved > 0) {
      const videoCount = compositions.filter(c => c.videoCdn).length;
      console.log(`${GREEN}  CDN URLs preserved from previous build: ${preserved} thumbnails, ${videoCount} videos${NC}`);
      console.log(`${YELLOW}  Note: cdn-urls.json not found — to refresh, clone orchestkit-demos beside this repo${NC}`);
    } else {
      console.log(`${YELLOW}  Note: cdn-urls.json not found and no prior CDN values to preserve — CDN fields omitted${NC}`);
    }
  }

  // Generate split modules for tree-shaking (docs/site/lib/generated/)
  generateSplitModules({
    totals,
    plugins,
    agents,
    agentsData,
    categories,
    compositions,
    skillsDetailed,
    skillsSummary
  });

  // Library: every item with its workflow station (home page library)
  const libraryCounts = writeLibraryData(skillsDetailed, agentsData, hookCounts);
  console.log(`${GREEN}  Library: ${libraryCounts.items} items (${libraryCounts.hooks} hooks + ${libraryCounts.skillScopedHooks} skill-scoped handlers in ${libraryCounts.skillsWithHooks} skills)${NC}`);

  // Generate barrel file for backward compatibility
  const tsOutputDir = path.dirname(TS_OUTPUT_FILE);
  if (!fs.existsSync(tsOutputDir)) {
    fs.mkdirSync(tsOutputDir, { recursive: true });
  }
  fs.writeFileSync(TS_OUTPUT_FILE, generateBarrelModule());
  console.log(`${GREEN}  Barrel module: ${TS_OUTPUT_FILE}${NC}`);

  // Summary
  console.log('');
  console.log(`${CYAN}============================================================${NC}`);
  console.log(`${CYAN}                    GENERATION COMPLETE${NC}`);
  console.log(`${CYAN}============================================================${NC}`);
  console.log(`  Total skills:           ${GREEN}${allSkillNames.length}${NC}`);
  console.log(`  Total agents:           ${GREEN}${agentFiles.length}${NC}`);
  console.log(`  Total hooks:            ${GREEN}${hookCounts.total}${NC}`);
  console.log(`  User-invocable:         ${GREEN}${userInvocableCount}${NC}`);
  console.log(`  ork skill count:        ${GREEN}${orkSkills.length}${NC}`);
  console.log(`  Output:                 ${GREEN}${TS_OUTPUT_FILE}${NC}`);
  console.log(`${CYAN}============================================================${NC}`);
  console.log('');
}

// Run when executed directly; a require() (the unit test) only gets the helpers.
if (require.main === module) generate();

module.exports = { displayText, displayMarkdown, displayDeep };
