#!/usr/bin/env node
// ============================================================================
// Skill Activation-Channel Orphan Detection
// ============================================================================
// A user-invocable skill is reachable four ways ("activation channels"):
//   direct    — a user types /ork:<skill>        (always available, not counted here)
//   chain     — another skill references it (/ork:x, /x, or skills:[] frontmatter)
//   subagent  — an agent is granted it (src/agents/*.md skills:[] frontmatter)
//   background— the skill itself is autonomous (cron / nightly / hourly / headless)
//
// A skill that ONLY has the direct channel is an "island": reachable only when a
// human remembers to type it. Islands are how skills silently rot (cf. prd-to-goal,
// telemetry-inspect — both had zero incoming references until wired in #<this PR>).
//
// This gate FAILS if any user-invocable skill has 0 automated channels (chain +
// subagent + background all empty) AND is not on STANDALONE_ALLOWLIST.
//
// To intentionally ship a direct-only command, add it to STANDALONE_ALLOWLIST
// with a one-line justification — that makes the choice explicit and reviewed.
//
// Usage: node tests/manifests/test-skill-activation-channels.mjs [--verbose]
// Exit:  0 = every user-invocable skill has a trigger path, 1 = island(s) found
// ============================================================================

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.CLAUDE_PROJECT_DIR
  || join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILLS = join(ROOT, 'src', 'skills');
const AGENTS = join(ROOT, 'src', 'agents');
const VERBOSE = process.argv.includes('--verbose');

const C = process.stdout.isTTY
  ? { r: '\x1b[0;31m', g: '\x1b[0;32m', y: '\x1b[1;33m', b: '\x1b[0;34m', n: '\x1b[0m' }
  : { r: '', g: '', y: '', b: '', n: '' };

// Direct-only commands that legitimately need no automated trigger.
// Keep this list SHORT and justified — each entry is a skill a human is expected
// to invoke explicitly, where chaining/granting would be artificial.
const STANDALONE_ALLOWLIST = {
  // Add entries as: 'skill-name': 'why it is intentionally direct-only',
  'design-context-extract':
    'hidden from the model by operator ruling 2026-12-07 (lean cut): reference skill kept installed and typed as /ork:design-context-extract; its agent and skill preloads were removed',
  'devops-deployment':
    'hidden from the model by operator ruling 2026-12-07 (lean cut): reference skill kept installed and typed as /ork:devops-deployment; its agent preloads were removed',
  'python-backend':
    'hidden from the model by operator ruling 2026-12-07 (lean cut): reference skill kept installed and typed as /ork:python-backend; its agent preloads were removed',
  'telemetry-inspect':
    'hidden from the model by operator ruling 2026-12-07 (lean cut): reference skill kept installed and typed as /ork:telemetry-inspect; its agent preload was removed',
  'testing-e2e':
    'hidden from the model by operator ruling 2026-12-07 (lean cut): reference skill kept installed and typed as /ork:testing-e2e; its agent preloads were removed',
  'audit-activation':
    'operator audit tool — user-invocable with disable-model-invocation: true by design (P3-A2); direct /ork-extras:audit-activation is the only intended trigger',
  remember:
    'typed-only alias of the remember verb of memory (disable-model-invocation: true by design, ruling 2026-11-17); the model reaches the verb through the memory skill',
  dream:
    'typed-only alias of the dream verb of memory (disable-model-invocation: true by design, ruling 2026-11-17); the model reaches the verb through the memory skill',
  'ci-sentinel':
    'typed-only alias of the sweep mode of ci-debug (disable-model-invocation: true by design, ruling 2026-11-17); the model reaches the mode through the ci-debug skill',
  careful:
    'operator guard: invoking it registers a session-long Bash hook, so turning it on must be a human decision; user-invocable with disable-model-invocation: true by design (claude.dev skills-10)',
  freeze:
    'operator guard: invoking it registers a session-long edit fence and takes the dir as a typed argument; user-invocable with disable-model-invocation: true by design (claude.dev skills-10)',
  'audit-full':
    'slash-only in the opt-in ork-extras plugin (trim stage 1 ruling): 0 Skill-tool and 0 typed calls in 90 days, so the model listing no longer carries it; the audit is run by typing /ork-extras:audit-full',
  'prompt-focus':
    'slash-only in the opt-in ork-extras plugin (trim stage 1 ruling): reads the operator\'s own prompts, so it runs only when typed as /ork-extras:prompt-focus',
  'design-import':
    'typed-only alias for the old command name: it runs design-to-code import and holds no logic; user-invocable with disable-model-invocation: true so the model sees only the merged skill. Remove with the alias after 2026-12-14',
  'design-ship':
    'typed-only alias for the old command name: it runs design-to-code ship and holds no logic; user-invocable with disable-model-invocation: true so the model sees only the merged skill. Remove with the alias after 2026-12-14',
  // setup and swarm-migrate left this list in #4981: ork:auto now routes to both
  // (SKILL.md table + routing-benchmark setup-* and mig-* cases), so they pass on
  // the chain channel instead of an allowlist entry.
};

// ---- parse a YAML frontmatter `skills:` field (inline [..] OR block list) ----
function frontmatterSkills(text) {
  const out = new Set();
  const inline = text.match(/^skills:\s*\[(.*?)\]/ms);
  if (inline) {
    for (const x of inline[1].split(',')) {
      const t = x.trim().replace(/^["']|["']$/g, '');
      if (t) out.add(t.split(/\s+/)[0]);
    }
  }
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^skills:\s*$/.test(lines[i])) {
      for (let j = i + 1; j < lines.length; j++) {
        const m = lines[j].match(/^\s*-\s*(.+?)\s*$/);
        if (!m) break;
        out.add(m[1].replace(/^["']|["']$/g, '').split(/\s+/)[0]);
      }
      break;
    }
  }
  return out;
}

function frontmatterFlag(text, field) {
  return new RegExp(`^${field}:\\s*true`, 'm').test(text);
}

// ---- collect skills ----
const skillDirs = readdirSync(SKILLS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

const skillText = {};
const userInvocable = [];
for (const name of skillDirs) {
  const p = join(SKILLS, name, 'SKILL.md');
  if (!existsSync(p)) continue;
  const t = readFileSync(p, 'utf8');
  skillText[name] = t;
  if (frontmatterFlag(t, 'user-invocable')) userInvocable.push(name);
}
const skillSet = new Set(skillDirs);

// ---- channel: chain (incoming refs from OTHER skills) ----
const chainedBy = new Map(skillDirs.map((n) => [n, new Set()]));
for (const [src, t] of Object.entries(skillText)) {
  const refs = new Set();
  // Both plugin namespaces: moved skills are referenced as /ork-extras:<skill> (#4936).
  for (const m of t.matchAll(/\/(?:ork(?:-extras)?:)?([a-z][a-z0-9-]{2,})/g)) refs.add(m[1]);
  for (const s of frontmatterSkills(t)) refs.add(s);
  for (const r of refs) if (skillSet.has(r) && r !== src) chainedBy.get(r).add(src);
}

// ---- channel: subagent (granted in an agent's skills: frontmatter) ----
const grantedBy = new Map(skillDirs.map((n) => [n, new Set()]));
for (const f of readdirSync(AGENTS).filter((x) => x.endsWith('.md'))) {
  const agent = f.replace(/\.md$/, '');
  for (const s of frontmatterSkills(readFileSync(join(AGENTS, f), 'utf8')))
    if (skillSet.has(s)) grantedBy.get(s).add(agent);
}

// ---- channel: background (skill is autonomous) ----
// #4697: every forked skill carries a `background: false` frontmatter line
// (#3093), so a bare `background:` arm counted a non-trigger as autonomous.
// Only `background: true` is a background trigger.
const BG = /autonomous|nightly|hourly|\bcron\b|background:\s*true\b|headless|stop hook|runs? (on a )?schedule|post-release|after (tagging|a release)|propose-don/i;

// ---- evaluate ----
console.log('');
console.log('══════════════════════════════════════════════════════════════════════');
console.log('  Skill Activation Channels — island detection');
console.log('  Every user-invocable skill needs chain, subagent, or background reach.');
console.log('══════════════════════════════════════════════════════════════════════');
console.log('');

const islands = [];
let wired = 0;
for (const s of userInvocable.sort()) {
  const chain = chainedBy.get(s).size;
  const sub = grantedBy.get(s).size;
  const bg = BG.test(skillText[s] || '');
  const auto = (chain > 0) + (sub > 0) + (bg ? 1 : 0);
  if (auto === 0) {
    if (s in STANDALONE_ALLOWLIST) {
      console.log(`  ${C.y}[ALLOW]${C.n} ${s} — direct-only by design (${STANDALONE_ALLOWLIST[s]})`);
    } else {
      console.log(`  ${C.r}[ISLAND]${C.n} ${s} — 0 automated channels (only reachable by typing /ork:${s})`);
      islands.push(s);
    }
  } else {
    wired++;
    if (VERBOSE) {
      const tags = [chain && `chain:${chain}`, sub && `subagent:${sub}`, bg && 'background'].filter(Boolean).join(' · ');
      console.log(`  ${C.g}[OK]${C.n} ${s} (${tags})`);
    }
  }
}

console.log('');
console.log('══════════════════════════════════════════════════════════════════════');
console.log(`  User-invocable skills:  ${C.b}${userInvocable.length}${C.n}`);
console.log(`  Wired (>=1 automated):  ${C.g}${wired}${C.n}`);
console.log(`  Allowlisted direct:     ${C.y}${Object.keys(STANDALONE_ALLOWLIST).length}${C.n}`);
console.log(`  Islands (no trigger):   ${islands.length ? C.r : C.g}${islands.length}${C.n}`);
console.log('');

if (islands.length) {
  console.log(`${C.r}FAILED${C.n} — ${islands.length} user-invocable skill(s) are islands: ${islands.join(', ')}`);
  console.log('  Give each a trigger path (pick one):');
  console.log('    • chain     — reference /ork:<skill> in a parent SKILL.md (or its skills:[] frontmatter)');
  console.log('    • subagent  — add it to a src/agents/<agent>.md skills:[] list');
  console.log('    • background— add an autonomous trigger (cron / Stop hook / release step)');
  console.log('  Or, if it is intentionally direct-only, add it to STANDALONE_ALLOWLIST with a reason.');
  process.exit(1);
}

if (userInvocable.length === 0) {
  // No user-invocable skills means no islands, but also nothing judged: an
  // empty or mis-rooted src/skills printed "PASSED - all 0" before
  // (gate-fault-arm audit 2026-09-06).
  console.log(`${C.r}FAILED${C.n} — zero user-invocable skills found under src/skills; nothing was checked.`);
  process.exit(1);
}

console.log(`${C.g}PASSED${C.n} — all ${userInvocable.length} user-invocable skills have a trigger path.`);
process.exit(0);
