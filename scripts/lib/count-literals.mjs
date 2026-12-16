/**
 * count-literals.mjs: find hand-typed component counts in markdown and MDX.
 *
 * The rule is lexical, never grammatical. A bare integer is a count literal when a count word
 * (skill, agent, hook, event, entry, or a model tier: opus, sonnet, haiku, inherit) sits within
 * three tokens after it or two before it. The window runs on across a soft line break inside one
 * paragraph, so wrapping a count away from its noun does not hide it. No sentence, clause,
 * table-row or subject parsing: that is what failed in #5535 (six review rounds) and #5558
 * (three more shapes). A governed page states no such literal at all; it renders a fact
 * instead (<Count k="..." />, a stamped README marker).
 *
 * Not literals, by construction:
 * - text inside a fenced code block (sample output, config, shell), and digits inside an
 *   inline code span (`claude --from-pr 123`);
 * - a line carrying the ignore marker WITH a reason: `docs-facts-ignore: <reason>`
 *   (in MDX `{/* docs-facts-ignore: historical, the 2026-06 release *\/}`,
 *   in markdown `<!-- docs-facts-ignore: ... -->`);
 * - a value inside a stamped marker `<!--ork:KEY-->N<!--/ork-->` (the build writes it);
 * - versions and decimals (2.1.332, 5.5), issue and PR refs (#3461), dates, ordered-list
 *   markers (1. ...), and numbers glued to or followed by a unit (50ms, 52 KB, 2x, 3rd, 90%);
 * - model versions (Sonnet 5, Opus 4+, Claude 4) and hyphen adjectives (3-tier), while
 *   "36-agent" is still a literal;
 * - link targets, URLs and href/src attribute values;
 * - a noun that is part of a path or file name (hooks.json, src/hooks/, agent_id).
 *
 * A bare `docs-facts-ignore` with no reason is itself reported: every exemption says why.
 *
 * The second half of this file (stale catalog totals, #5827) is the value-compare scan over
 * every live surface; it lives here because docs.yml already path-filters this file.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

export const IGNORE_MARKER = 'docs-facts-ignore';

// A reason is words, not punctuation: `docs-facts-ignore: ""`, `: <reason>`, `: ...` and a
// one-word stub are malformed. The reason runs to the end of its comment (-->, */, }) or line.
const REASON_PLACEHOLDERS = new Set(['reason', 'why', 'todo', 'tbd', 'fixme', 'xxx', 'na', 'none', 'ignore', 'skip']);
/** The reason text of the first ignore marker on a line: null without a marker, '' when empty. */
export function ignoreReason(line) {
  const at = line.indexOf(IGNORE_MARKER);
  if (at < 0) return null;
  const rest = line.slice(at + IGNORE_MARKER.length);
  if (!rest.startsWith(':')) return '';
  return rest
    .slice(1)
    .split(/-->|\*\/|\}|<\//)[0]
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/[^A-Za-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/** True when the line carries a marker whose reason is substantive: two or more real words. */
export function hasIgnoreReason(line) {
  const reason = ignoreReason(line);
  if (!reason) return false;
  const words = reason.split(' ').filter((w) => /[A-Za-z]{2,}/.test(w) && !REASON_PLACEHOLDERS.has(w.toLowerCase()));
  return words.length >= 2;
}

const COUNT_NOUNS = new Set(['skill', 'skills', 'agent', 'agents', 'hook', 'hooks', 'event', 'events', 'entry', 'entries']);
const MODEL_TIERS = new Set(['opus', 'sonnet', 'haiku', 'inherit']);
// A unit word right after a number makes it a measure, not a count: "52 KB", "50 ms".
const UNITS = new Set(['kb', 'mb', 'gb', 'ms', 's', 'sec', 'secs', 'second', 'seconds', 'min', 'mins', 'minute', 'minutes', 'hour', 'hours', 'day', 'days', 'token', 'tokens', 'line', 'lines', 'byte', 'bytes', 'char', 'chars', 'percent', 'x']);
const FORWARD = 3;
const BACKWARD = 3;

// Tokens: words and digit runs (with thousands separators and dotted tails kept whole so a
// version or decimal is one token and can be skipped).
// A possessive stays one word ("OrchestKit's"), so it does not push a noun out of the window.
const TOKEN = /[A-Za-z][A-Za-z0-9]*(?:['’]s\b)?|\d+(?:,\d{3})*(?:\.\d+)*/g;

/** Blank everything on a line that can never hold a governed literal. Keeps column offsets. */
function scrub(line) {
  const blank = (s) => ' '.repeat(s.length);
  return line
    .replace(/<!--ork:[\w.-]+-->\d+<!--\/ork-->/g, (s) => ' STAMPED' + blank(s).slice(8))
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    // A self-closing component (<Count k="agents" />) is a rendered value, not words.
    .replace(/<[A-Z][\w.]*\b[^<>]*\/>/g, blank)
    .replace(/\]\([^)]*\)/g, blank)
    .replace(/\b(?:href|src|to)=("[^"]*"|'[^']*')/g, blank)
    .replace(/https?:\/\/\S+/g, blank)
    .replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, blank)
    // Digits inside an inline code span are code or sample output (`--from-pr 123`,
    // `Hooks: 0 active`). The words stay, so "6 agents use `opus`" is still a literal.
    .replace(/`[^`]*`/g, (s) => s.replace(/\d/g, ' '));
}

function tokenize(line) {
  const toks = [];
  for (const m of line.matchAll(TOKEN)) {
    const text = m[0];
    const start = m.index;
    const end = start + text.length;
    const before = line[start - 1] ?? '';
    const after = line[end] ?? '';
    if (/^\d/.test(text)) {
      // Skip versions/decimals, refs (#12, v10, $5), and numbers glued to a unit or suffix.
      const skip =
        text.includes('.') ||
        /[#$vV@\w]/.test(before) ||
        // An identifier such as GH-4146 or PR-12.
        (before === '-' && /[A-Za-z]/.test(line[start - 2] ?? '')) ||
        /[A-Za-z%_]/.test(after);
      toks.push({ kind: 'num', text, start, end, skip });
    } else {
      const lower = text.toLowerCase();
      // A noun inside a path or file name is not a count noun: hooks.json, src/hooks/, agent_id.
      const inPath = /[/._]/.test(before) || /^[/_]|^\.[A-Za-z]/.test(line.slice(end, end + 2));
      toks.push({ kind: 'word', text, lower, start, end, inPath });
    }
  }
  return toks;
}

// A line that starts a new markdown block: the window never reaches across its start.
const BLOCK_START = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\||>)/;

function isCountWord(w) {
  return w && w.kind === 'word' && !w.inPath && (COUNT_NOUNS.has(w.lower) || MODEL_TIERS.has(w.lower));
}

/** Prepare one line: scrubbed text, tokens, and whether its numbers are exempt. */
function prepare(raw) {
  const line = scrub(raw);
  return { raw, line, toks: tokenize(line), exempt: hasIgnoreReason(raw) };
}

/**
 * Literals on one prepared line. `before` and `after` are the token lists of the neighbouring
 * lines of the same paragraph (empty when the line starts or ends its block), so a count
 * wrapped onto the next line, away from its noun, is still found.
 */
function literalsOf(p, before = [], after = []) {
  if (p.exempt) return [];
  const { line, toks, raw } = p;
  // An ordered-list marker ("1. Check which hook") is a position, not a count.
  const listMarker = /^\s*\d+[.)]\s/.test(line);
  const out = [];
  const hits = new Map();
  toks.forEach((t, i) => {
    if (t.kind !== 'num' || t.skip) return;
    if (i === 0 && listMarker) return;
    const next = toks[i + 1];
    const prev = toks[i - 1];
    const gap = next ? line.slice(t.end, next.start) : '';
    if (next?.kind === 'word' && UNITS.has(next.lower) && !gap.trim()) return;
    // "3-tier", "5-dimension": a hyphen compound with a non-count word is an adjective.
    // "36-agent" stays a literal.
    if (next?.kind === 'word' && gap === '-' && !COUNT_NOUNS.has(next.lower)) return;
    // A number right after a model name is its version: "Sonnet 5", "Opus 4+", "Claude 4".
    if (prev?.kind === 'word' && (MODEL_TIERS.has(prev.lower) || prev.lower === 'claude') && !line.slice(prev.end, t.start).trim()) return;
    if (line[t.end] === '+') return;
    const forward = [...toks.slice(i + 1), ...after].slice(0, FORWARD);
    const backward = [...before, ...toks.slice(0, i)].slice(-BACKWARD);
    const hit = forward.find(isCountWord) ?? [...backward].reverse().find(isCountWord);
    if (hit) hits.set(i, hit);
  });
  // A numerator takes its denominator's verdict: in "31 of OrchestKit's 36 agents" or
  // "31 / 36 agents" the 36 is a literal, so the 31 is too.
  toks.forEach((t, i) => {
    if (t.kind !== 'num' || t.skip || hits.has(i)) return;
    if (i === 0 && listMarker) return;
    const next = toks[i + 1];
    const isFraction = next && (/^\s*\/\s*$/.test(line.slice(t.end, next.start)) || (next.kind === 'word' && (next.lower === 'of' || next.lower === 'out')));
    if (!isFraction) return;
    for (let j = i + 1; j <= i + 4 && j < toks.length; j++) {
      if (toks[j].kind === 'num') {
        if (hits.has(j)) hits.set(i, hits.get(j));
        break;
      }
    }
  });
  for (const [i, hit] of [...hits].sort(([a], [b]) => a - b)) {
    const t = toks[i];
    const sameLine = toks.includes(hit);
    const snippet = sameLine
      ? raw.slice(Math.min(t.start, hit.start), Math.max(t.end, hit.end))
      : `${t.text} ... ${hit.text}`;
    out.push({ col: t.start + 1, value: Number(t.text.replace(/,/g, '')), noun: hit.lower, snippet });
  }
  return out;
}

/** Literals on a single line (no neighbours). */
export function literalsInLine(rawLine) {
  return literalsOf(prepare(rawLine));
}

/**
 * Literals in a whole file. Fenced code blocks (``` or ~~~) are skipped; frontmatter is scanned
 * (MDX components do not run there, so a count in a title or description must be reworded).
 * The window joins a line with its neighbours inside one paragraph: never across a blank line,
 * a fence, or the start of a list item, heading, table row or quote.
 * Returns [{ line, col, value, noun, snippet, kind }], kind 'literal' or 'bare-marker'.
 */
export function literalsInText(text) {
  const raws = text.split('\n');
  const prepared = new Array(raws.length).fill(null);
  let fence = null;
  raws.forEach((raw, i) => {
    const f = raw.match(/^\s*(```+|~~~+)/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence || !raw.trim()) return;
    prepared[i] = prepare(raw);
  });
  // Lines a and a+1 are one paragraph when both are prose and a+1 starts no new block.
  const joined = (a) => prepared[a] && prepared[a + 1] && !BLOCK_START.test(raws[a + 1]) && !/^\s*(\||#)/.test(raws[a]);
  const out = [];
  prepared.forEach((p, i) => {
    if (!p) return;
    if (p.raw.includes(IGNORE_MARKER) && !p.exempt) {
      out.push({ line: i + 1, col: p.raw.indexOf(IGNORE_MARKER) + 1, value: null, noun: null, snippet: IGNORE_MARKER, kind: 'bare-marker' });
      return;
    }
    const before = joined(i - 1) ? prepared[i - 1].toks : [];
    const after = joined(i) ? prepared[i + 1].toks : [];
    for (const l of literalsOf(p, before, after)) out.push({ line: i + 1, ...l, kind: 'literal' });
  });
  return out;
}

// ════════════════════════════════════════════════════════════════════════════
// Stale catalog totals on EVERY tracked file (#5827)
//
// check-docs-facts began as an inclusion list (GOVERNED pages) plus a ratchet over docs
// content. A stale count in a file nobody listed (docs/site/lib, components, a skill
// reference, a source comment) was never read, so "36 agents" outlived the 33-agent tree.
// This scan inverts the default: every tracked file is read unless git or its content says it
// is binary, or it is on the explicit EXCLUDED list below with a reason. A text file too large
// to read is reported, never skipped in silence.
//
// A catalog claim, lexically (no grammar, the lesson of #5535 / #5558), on a line with inline
// formatting removed (`999` agents, **999** agents, [999 agents](url) read as 999 agents):
//   - `N skills|agents|hooks|commands|wrappers`, one space after the number, or
//     `N <qualifier> <noun>` with a qualifier from QUALIFIERS ("18 sonnet agents").
//   - `starter N`, `N starter`, `starter ... N skills`: the skills.sh starter size.
//
// An unqualified claim is compared with the TOTAL of its noun. A subtotal is accepted only when
// the text names the subset with a qualifier from QUALIFIERS, near the claim, and then the
// number must equal that subset. "25 agents grant context7" passes while it is true; "25
// agents" alone does not, even though 25 is some subtotal.
// Claim or usage is decided from the surrounding words FIRST, before size:
//   - usage ("up to 14 agents per run", "5 agents in parallel", "spawns 3 agents", "the 4 agents
//     it uses") is never read as a catalog total, at any size;
//   - catalog phrasing ("ships 14 skills", "includes N", "has N", "comes with N", "all N",
//     "N agents in OrchestKit", a heading, a table cell) is compared with the total at ANY size,
//     zero included: "OrchestKit ships 14 skills" and "ships 0 hooks" fail on a 35-skill,
//     9-hook tree;
//   - only a neutral mention falls back to size: skills, agents and commands below MIN_CLAIM
//     are not read ("12 skills loaded"); hooks have no lower bound beyond zero, the whole hook
//     catalog is a handful, so "10 hooks" is a total claim.
// Look-alikes that never count catalog members: a number after a product name is its version
// ("React 19 hooks"), and "hook events", "hook ids", "hook processes", "hooks.json" are not hooks;
// "14 agent hooks" counts hooks of a kind, not agents.
//
// Exempt: a line carrying `docs-facts-ignore: <reason>` (a reason of two or more words; a
// malformed marker is itself reported); a number inside a URL, a link target, a date or an
// issue ref.
// ════════════════════════════════════════════════════════════════════════════

/** Below this, a NEUTRAL count of skills, agents or commands is not read (no catalog or usage words). */
export const MIN_CLAIM = 20;
const MIN_BY_FAMILY = { skill: MIN_CLAIM, agent: MIN_CLAIM, command: MIN_CLAIM, hook: 1 };
// A number right after one of these is a version: "React 19 hooks", "Node 24 skills".
const VERSIONED = /\b(?:react|node|python|vue|angular|ios|android|java|es|claude|opus|sonnet|haiku|next\.?js)\s*$/i;

// Usage: the words say how many run or are picked, not how many exist.
const USAGE_BEFORE = /\b(?:up\s+to|at\s+most|max(?:imum)?(?:\s+of)?|no\s+more\s+than|fewer\s+than|less\s+than|spawn(?:s|ed|ing)?|launch(?:es|ed|ing)?|dispatch(?:es|ed|ing)?|fan(?:s|ned)?\s+out(?:\s+to)?|runs?|running|pick(?:s|ed)?|select(?:s|ed)?|load(?:s|ed)?)\s+(?:(?:the|its|their|a|another|only|just|all)\s+)*$/i;
const USAGE_AFTER = /^\s*(?:in\s+parallel|at\s+once|concurrently|in\s+flight|per\s+(?:run|pass|wave|task|turn|session|request|call|step|phase|batch|review|prompt|issue|pr)\b|(?:it|they|that\s+it|which\s+it|this\s+skill|the\s+skill)\s+(?:uses?|spawns?|loads?|runs?|picks?|calls?|dispatches)\b|(?:are\s+)?(?:loaded|selected|spawned|dispatched|launched|running)\b)/i;
// Catalog: the words say how many the product ships.
const CATALOG_BEFORE = /(?:\b(?:ships?|shipping|shipped(?:\s+with)?|includes?|including|contains?|bundles?|comes?\s+with|has|have|offers?|provides?|registers?|catalog\s+of|total\s+of)|\b(?:orchestkit|ork|the\s+plugin)['’]s)\s+(?:(?:the|its|all|over|exactly|now|currently|today)\s+)*$/i;
const CATALOG_AFTER = /^\s*(?:(?:in|across|from)\s+(?:orchestkit|ork|the\s+(?:plugin|catalog|tree|repo|box))\b|(?:ship|ships|are\s+shipped|in\s+total|in\s+all)\b)/i;
// "all N" is a catalog claim ("all 14 skills") unless the line scopes it to one run, mode or PR:
// "Launch ALL 5 agents", "| Full-stack | All 6 agents |", "all 6 skills in this PR".
const ALL_BEFORE = /\ball\s+$/i;
const RUN_SCOPE = /\b(?:launch(?:es|ed|ing)?|spawn(?:s|ed|ing)?|in\s+parallel|scope|full-stack|full\s+verification|(?:in\s+)?this\s+(?:PR|run|skill|wave|review|pass))\b/i;
// A markdown heading or a table row states a catalog fact when it names the catalog: "## The
// OrchestKit catalog: 12 agents", "| Plugin total | 12 agents |". A heading or row about one
// skill's run ("### Phase 4 (5 Agents)", "| Tier 2 | 4 agents |") stays neutral.
const CATALOG_LINE = /^\s*(?:#{1,6}\s|\|)/;
const CATALOG_NAMED = /\b(?:orchestkit|ork|catalog|plugin|in\s+total|in\s+all)\b/i;

/**
 * 'usage', 'catalog' or 'neutral' for the claim at [start, end) of a scrubbed line.
 * "all N" goes by its line; otherwise usage wins over catalog, so "has up to 14 agents per run"
 * stays usage.
 */
export function claimKind(line, start, end, raw = line) {
  const before = line.slice(0, start);
  const after = line.slice(end);
  // "all N" is judged by its line first: "all 36 agents loaded" claims the whole catalog loads.
  if (ALL_BEFORE.test(before)) return RUN_SCOPE.test(line) ? 'usage' : 'catalog';
  if (USAGE_BEFORE.test(before) || USAGE_AFTER.test(after)) return 'usage';
  if (CATALOG_BEFORE.test(before) || CATALOG_AFTER.test(after) || (CATALOG_LINE.test(raw) && CATALOG_NAMED.test(line))) return 'catalog';
  return 'neutral';
}

const MODEL_WORDS = ['opus', 'sonnet', 'haiku', 'inherit'];
const HOOK_EVENT = /^hooks\.byEvent\.(.+)$/;

/**
 * The words that name a subset, per fact key. A subtotal is accepted only when one of these
 * appears near the claim (QUALIFIER_REACH characters either side) and the number equals the
 * value of that key. Anything not listed here is compared with the total.
 */
export function qualifiersFor(flat) {
  const out = [];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const key of Object.keys(flat)) {
    let m;
    if (key === 'skills.invocable') out.push({ key, families: ['skill', 'command'], re: /\b(?:user-)?invocable\b|\bslash commands?\b/i });
    else if ((m = key.match(/^agents\.byModel\.(\w+)$/))) out.push({ key, families: ['agent'], re: new RegExp(`\\b${esc(m[1])}\\b`, 'i') });
    else if ((m = key.match(/^mcpGrant\.(.+)$/))) out.push({ key, families: ['agent'], re: new RegExp(`(?<![\\w-])${esc(m[1])}(?![\\w-])`, 'i') });
    else if ((m = key.match(/^mcpOnly\.(.+)$/))) out.push({ key, families: ['agent'], re: new RegExp(`\\bonly\\b.{0,40}(?<![\\w-])${esc(m[1])}(?![\\w-])|(?<![\\w-])${esc(m[1])}(?![\\w-]).{0,40}\\bonly\\b`, 'i') });
    else if (key === 'hooks.global') out.push({ key, families: ['hook'], re: /\bglobal\b/i });
    else if (key === 'hooks.shipped') out.push({ key, families: ['hook'], re: /\bshipped\b|\bin hooks\.json\b/i });
    else if (key === 'hooks.skill') out.push({ key, families: ['hook'], re: /\bskill-scoped\b|\bskill frontmatter\b/i });
    else if (key === 'hooks.async') out.push({ key, families: ['hook'], re: /\basync\b/i });
    else if (key === 'hooks.http') out.push({ key, families: ['hook'], re: /\bhttp\b/i });
    else if (key === 'hooks.agent') out.push({ key, families: ['hook'], re: /\bagent-type\b|\btype:\s*agent\b/i });
    else if (key === 'hooks.once') out.push({ key, families: ['hook'], re: /\bonce:\s*true\b/i });
    else if ((m = key.match(HOOK_EVENT))) out.push({ key, families: ['hook'], re: new RegExp(`\\b${esc(m[1])}\\b`) });
  }
  return out;
}
const QUALIFIER_REACH = 48;
// A qualifier between number and noun: "18 sonnet agents", "8 global hooks", "28 user-invocable skills".
const INNER_QUALIFIER = `(?:${[...MODEL_WORDS, 'global', 'shipped', 'async', 'http', 'skill-scoped', 'user-invocable', 'invocable', 'PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'Stop', 'PreCompact', 'Elicitation', 'UserPromptSubmit', 'SubagentStop', 'Notification'].join('|')})`;

/**
 * Paths the scan does not read. Everything else that git tracks is read.
 * Each entry is [match, reason, example]: a string with a trailing slash is a directory prefix
 * from the root, any other string is one file, a RegExp matches the relative path. The example
 * is a path the entry must exclude; tests/ci/test-stale-counts.mjs plants a stale count there.
 */
export const EXCLUDED = [
  // History: a count that was true on the day it was written.
  ['CHANGELOG.md', 'release history: each line was true at its release', 'CHANGELOG.md'],
  ['release-notes/', 'per-release reviewed notes quote the catalog size of their release', 'release-notes/v1.0.0.md'],
  ['docs/site/lib/generated/changelog-data.ts', 'generated from CHANGELOG.md', 'docs/site/lib/generated/changelog-data.ts'],
  [/^docs\/[a-z0-9]+--[^/]+\//, 'docs/<type>--<branch>/ is a per-PR playground, frozen at its PR', 'docs/fix--thing/index.html'],
  ['docs/audits/', 'dated audit reports, each frozen at its audit', 'docs/audits/some-audit.md'],
  ['docs/adr/', 'architecture decision records, frozen when decided', 'docs/adr/0001-decision.md'],
  ['docs/playgrounds/', 'dated playground snapshots, frozen at their PR', 'docs/playgrounds/old.html'],
  ['docs/site/public/lab/', 'published per-PR playgrounds, frozen at their PR', 'docs/site/public/lab/some-pr.html'],
  ['docs/site/lab-manifest/', 'per-PR playground manifests, frozen at their PR', 'docs/site/lab-manifest/some-pr.json'],
  ['docs/site/approved-design/', 'approved mockups, frozen by design', 'docs/site/approved-design/mockup.html'],
  [/-(?:20\d\d-\d\d-\d\d|[a-z]{3}20\d\d)\.md$/, 'a file named for its date is a dated note', 'docs/notes/plan-2026-01-02.md'],
  ['src/skills/doctor/references/version-compatibility.md', 'per-release adoption log: each row states the catalog size of its release', 'src/skills/doctor/references/version-compatibility.md'],
  ['docs/site/content/docs/reference/skills/doctor/references/version-compatibility/', 'generated copy of the per-release adoption log', 'docs/site/content/docs/reference/skills/doctor/references/version-compatibility/index.mdx'],
  ['shared/cc-adoption-gaps.json', 'per-release adoption ledger: dispositions quote the catalog of their release', 'shared/cc-adoption-gaps.json'],
  ['shared/cc-snapshots/', 'verbatim Claude Code changelog snapshots', 'shared/cc-snapshots/2.1.300.md'],
  ['docs/site/lib/generated/cc-adoption-data.ts', 'generated from the per-release adoption ledger', 'docs/site/lib/generated/cc-adoption-data.ts'],
  ['shared/cc-support.json', 'dated owner-decision narrative in the reason field; the floor itself is read by the facts module', 'shared/cc-support.json'],
  ['orchestkit-demos/', 'Remotion demo compositions, each frozen at the release it was filmed for', 'orchestkit-demos/src/Demo.tsx'],
  ['docs/site/lib/generated/pipeline-gallery-data.ts', 'demo prompt gallery, frozen with the demos it describes (no live generator)', 'docs/site/lib/generated/pipeline-gallery-data.ts'],
  ['docs/ARCHITECTURE.md', 'snapshot pinned to a sha ("Read at <sha>", every tag is at that sha)', 'docs/ARCHITECTURE.md'],
  ['docs/architecture/', 'rendered page of docs/ARCHITECTURE.md, pinned to the same sha (read_at in page.json)', 'docs/architecture/page.json'],
  ['docs/catalog-currency-audit/', 'audit report and gap list, frozen at the audit', 'docs/catalog-currency-audit/GAPS.md'],
  ['docs/readme-hero-banner/', 'banner design preview, frozen at its approval', 'docs/readme-hero-banner/banner-preview.html'],
  ['docs/release-window-786/', 'release-window recap pages, frozen at that window', 'docs/release-window-786/slideshow.html'],
  ['docs/marketplace-submission.md', 'submission prep dated 2026-07-30, quotes the listing text as it was sent', 'docs/marketplace-submission.md'],
  // Generated by scripts/_build-docs-generate.py, which computes each count from the tree on
  // every build; the build (not this scan) is what keeps them current.
  ['docs/site/content/docs/skills/by-category/', 'per-category totals computed from the tree by the docs build', 'docs/site/content/docs/skills/by-category/core.mdx'],
  ['docs/site/content/docs/skills/reference-skills.mdx', 'reference-skill total computed from the tree by the docs build', 'docs/site/content/docs/skills/reference-skills.mdx'],
  ['.github/workflows/', 'CI comments narrate dated incidents ("a 51-skill sweep", "was 163"); workflow edits need an operator allowlist', '.github/workflows/ci.yml'],
  // Fixtures: mock data and assertions that pin a frozen sample, never a live claim.
  [/(?:^|\/)(?:tests|__tests__)\//, 'test fixtures pin dated samples; the live claims they exercise are scanned in their own files', 'tests/fixtures/old.sh'],
  [/(?:^|\/)\.claude\/agent-memory\//, 'agent memory notes, dated', 'docs/site/.claude/agent-memory/agent/note.md'],
  // Copies, not authored text.
  ['plugins/', 'byte copies assembled from src/ and manifests/ by npm run build', 'plugins/ork/skills/old.md'],
  // This gate's own sources quote stale numbers and the marker syntax on purpose.
  ['scripts/lib/count-literals.mjs', 'the detector documents its own examples and the marker syntax', 'scripts/lib/count-literals.mjs'],
  ['scripts/check-docs-facts.mjs', 'the gate quotes the marker syntax in its messages', 'scripts/check-docs-facts.mjs'],
];

/** Above this a text file is not read; it is reported so a person excludes or splits it. */
export const MAX_BYTES = 2_000_000;

const NOUN_RE = new RegExp(String.raw`(?<![\w.#$/@:,-])(\d{1,4})\+?[ ](?:(${INNER_QUALIFIER})[ ])?(skills?|agents?|hooks?|commands?|wrappers?)\b(?![.\/-]\w)(?!\s+(?:events?|ids?|process(?:es)?|outputs?|hooks?)\b)`, 'gi');
// "46 agent runs", "481 Agent calls": a singular noun before runs or calls counts runs, not members.
const RUNS_OR_CALLS = /^\s+(?:runs?|calls?)\b/i;
const STARTER_PATTERNS = [
  /\bstarter\s+(\d{1,3})\b(?!\.\d)/gi,
  /\b(\d{1,3})[ -]skill starter\b/gi,
  /\b(\d{1,3})\s+starter\b/gi,
  /\bstarter\b[^\n.]{0,24}?\b(\d{1,3})\s+skills\b/gi,
];

const TOTALS = { skill: 'skills', agent: 'agents', hook: 'hooks', command: 'commands' };

/** Replace what can hold a number that is not a claim. */
function scrubClaims(line) {
  const blank = (s) => ' '.repeat(s.length);
  return line
    .replace(/<!--ork:[\w.-]+-->\d+<!--\/ork-->/g, blank)
    .replace(/\b(?:href|src|to)=("[^"]*"|'[^']*')/g, blank)
    .replace(/https?:\/\/[^\s"'<>)\]]+/g, blank)
    .replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, blank);
}

/**
 * Inline formatting off: a link keeps its text, inline HTML tags, backticks and emphasis
 * markers go, so `999` agents, **999** agents and [999 agents](u) all read "999 agents".
 * Snake_case identifiers keep their underscores.
 */
export function plainText(line) {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<\/?(?:code|strong|em|b|i|u|s|span|mark|kbd|a|abbr|sup|sub|tt|var|samp)\b[^>]*>/gi, '')
    .replace(/`+/g, '')
    .replace(/\*+|~~/g, '')
    .replace(/(?<!\w)_+|_+(?!\w)/g, '');
}

/** Facts to compare against: the totals, the named subsets, the starter size. */
export function expectedFrom(flat, starterSize) {
  const totals = Object.fromEntries(Object.entries(TOTALS).map(([n, k]) => [n, flat[k]]));
  return { totals, qualifiers: qualifiersFor(flat), flat, starter: starterSize };
}

/** The skills.sh starter size: the `-s` flags in docs/site/lib/host-installs.ts, or null. */
export function starterSizeOf(root) {
  const file = path.join(root, 'docs/site/lib/host-installs.ts');
  if (!existsSync(file)) return null;
  const m = readFileSync(file, 'utf8').match(/SKILLS_SH_STARTER\s*=\s*"([^"]+)"/);
  return m ? (m[1].match(/(?:^|\s)-s\s/g) ?? []).length : null;
}

/** The verdict on one claim: null when true, else the value the text should state. */
function judge(expect, family, value, inner, context) {
  const named = expect.qualifiers.filter((q) => q.families.includes(family) && (inner ? q.re.test(inner) : q.re.test(context)));
  if (inner) {
    // "18 sonnet agents": the qualifier IS the subset; compare with it only.
    if (named.length === 0) return null; // a qualifier word that names no fact of this noun (no sonnet hooks)
    return named.some((q) => expect.flat[q.key] === value) ? null : { want: expect.flat[named[0].key], subset: named[0].key };
  }
  if (value === expect.totals[family]) return null;
  if (named.some((q) => expect.flat[q.key] === value)) return null;
  return named.length ? { want: expect.flat[named[0].key], subset: named[0].key, total: expect.totals[family] } : { want: expect.totals[family] };
}

/**
 * Stale claims and malformed ignore markers in one text.
 * Returns [{ line, col, snippet, kind, value, want, subset? }]; kind 'marker' is a marker
 * without a substantive reason.
 */
export function staleClaimsInText(text, expect) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    const reason = ignoreReason(raw);
    if (reason !== null) {
      if (hasIgnoreReason(raw)) return;
      out.push({ line: i + 1, col: raw.indexOf(IGNORE_MARKER) + 1, snippet: raw.slice(raw.indexOf(IGNORE_MARKER)).slice(0, 60).trim(), kind: 'marker', value: null, want: null });
    }
    const line = scrubClaims(plainText(raw));
    for (const m of line.matchAll(NOUN_RE)) {
      const value = Number(m[1]);
      const noun = m[3].toLowerCase().replace(/s$/, '');
      const family = noun === 'wrapper' ? 'command' : noun;
      if (VERSIONED.test(line.slice(0, m.index))) continue;
      // Claim or usage from context first; size only decides a neutral mention.
      const kind = claimKind(line, m.index, m.index + m[0].length, raw);
      if (kind === 'usage') continue;
      // A named subset ("4 opus agents") is precise at any size.
      if (kind === 'neutral' && value < (m[2] ? 1 : MIN_BY_FAMILY[family])) continue;
      if (!/s$/i.test(m[3]) && RUNS_OR_CALLS.test(line.slice(m.index + m[0].length))) continue;
      const context = line.slice(Math.max(0, m.index - QUALIFIER_REACH), m.index + m[0].length + QUALIFIER_REACH);
      const verdict = judge(expect, family, value, m[2], context);
      if (verdict) out.push({ line: i + 1, col: m.index + 1, snippet: m[0], kind: family, value, ...verdict });
    }
    if (expect.starter != null) {
      const seen = new Set();
      for (const pat of STARTER_PATTERNS) {
        for (const m of line.matchAll(pat)) {
          const value = Number(m[1]);
          const key = `${m.index}:${value}`;
          if (value === expect.starter || seen.has(key)) continue;
          seen.add(key);
          out.push({ line: i + 1, col: m.index + 1, snippet: m[0], kind: 'starter', value, want: expect.starter });
        }
      }
    }
  });
  return out;
}

/** The EXCLUDED entry that covers a relative path, or undefined. */
export function exclusionFor(rel) {
  return EXCLUDED.find(([p]) => {
    if (p instanceof RegExp) return p.test(rel);
    return p.endsWith('/') ? rel.startsWith(p) : rel === p;
  });
}

const TOOL_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'coverage']);

/** Every file git tracks under root, or every file on disk when root is not a git top level. */
function candidates(root) {
  try {
    const prefix = execFileSync('git', ['-C', root, 'rev-parse', '--show-prefix'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (prefix === '') {
      const list = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return list.split('\0').filter(Boolean);
    }
  } catch {
    // not a git checkout: fall through to the walk
  }
  const out = [];
  (function walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!TOOL_DIRS.has(e.name)) walk(abs);
      } else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  })(root);
  return out;
}

/** The first 8000 bytes of a file. */
function headOf(abs) {
  const fd = openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(8000);
    return buf.subarray(0, readSync(fd, buf, 0, 8000, 0));
  } finally {
    closeSync(fd);
  }
}

/** Binary by content, the way git decides: a NUL byte in the first 8000 bytes. */
function isBinary(head) {
  return head.includes(0);
}

/**
 * The scan set: { files, oversized, binary }. files are the text files to read; oversized are
 * text files above MAX_BYTES (reported, not read); binary is how many were binary by content.
 */
export function scanTree(root) {
  const files = [];
  const oversized = [];
  let binary = 0;
  for (const rel of candidates(root)) {
    if (exclusionFor(rel)) continue;
    const abs = path.join(root, rel);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue; // tracked but deleted in the working tree
    }
    if (!st.isFile()) continue;
    if (isBinary(headOf(abs))) {
      binary++;
      continue;
    }
    if (st.size > MAX_BYTES) {
      oversized.push({ rel, size: st.size });
      continue;
    }
    files.push(rel);
  }
  return { files: files.sort(), oversized, binary };
}

/** The text files the scan reads: [relative path]. */
export function liveFiles(root) {
  return scanTree(root).files;
}
