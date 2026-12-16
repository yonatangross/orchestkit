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

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const IGNORE_MARKER = 'docs-facts-ignore';
export const IGNORE_WITH_REASON = /docs-facts-ignore:\s*[^\s*/>-][^*/>]*/;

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
  return { raw, line, toks: tokenize(line), exempt: IGNORE_WITH_REASON.test(raw) };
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
// Stale catalog totals on EVERY live surface (#5827)
//
// check-docs-facts began as an inclusion list (GOVERNED pages) plus a ratchet over docs
// content. A stale count in a file nobody listed (docs/site/lib, components, a skill
// reference, a source comment) was never read, so "36 agents" outlived the 33-agent tree.
// This scan inverts the default: every text file under the root is read unless it is on the
// explicit EXCLUDED list below, and each exclusion says why.
//
// A catalog-total claim, lexically (no grammar, the lesson of #5535 / #5558):
//   - `N skills|agents|hooks|commands|wrappers`, N >= MIN_CLAIM, one space after the number.
//     An adjective between number and noun ("23 sonnet agents", "119 global hooks") is a
//     qualified subset, so it never matches. "N agent runs" and "N Agent calls" are not
//     catalog members either.
//   - `starter N`, `N starter`, `starter ... N skills`: the skills.sh starter size.
//
// A claim is stale when N equals no current fact of that noun family (skills.*, agents.* and
// the mcpGrant/mcpOnly splits, hooks.*, commands). "28 agents grant context7" passes while it
// is true and fails the day the grant count moves, which is the point.
//
// Exempt: a line carrying `docs-facts-ignore: <reason>`; a number inside a URL, a link
// target, a date or an issue ref.
// ════════════════════════════════════════════════════════════════════════════

/** Smaller numbers are subsets ("5 agents in parallel"), never a catalog total. */
export const MIN_CLAIM = 20;

/**
 * Paths the scan does not read. Everything else under the root is read.
 * Each entry is [prefix-or-basename-match, reason]; a trailing slash means a directory prefix.
 */
// Tool and build directories: not repo content, never listed in EXCLUDED.
const TOOL_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'coverage']);

export const EXCLUDED = [
  // History: a count that was true on the day it was written.
  ['CHANGELOG.md', 'release history: each line was true at its release'],
  ['release-notes/', 'per-release reviewed notes quote the catalog size of their release'],
  ['docs/site/lib/generated/changelog-data.ts', 'generated from CHANGELOG.md'],
  [/^docs\/(?!site\/)[^/]+\//, 'docs/<slug>/ holds per-PR playgrounds, audits, ADRs and dated plans, frozen at their PR; docs/*.md and docs/site/ stay scanned'],
  ['docs/site/public/lab/', 'published per-PR playgrounds, frozen at their PR'],
  ['docs/site/lab-manifest/', 'per-PR playground manifests, frozen at their PR'],
  ['docs/site/approved-design/', 'approved mockups, frozen by design'],
  [/-(?:20\d\d-\d\d-\d\d|[a-z]{3}20\d\d)\.md$/, 'a file named for its date is a dated note'],
  ['src/skills/doctor/references/version-compatibility.md', 'per-release adoption log: each row states the catalog size of its release'],
  ['docs/site/content/docs/reference/skills/doctor/references/version-compatibility/', 'generated copy of the per-release adoption log'],
  ['shared/cc-adoption-gaps.json', 'per-release adoption ledger: dispositions quote the catalog of their release'],
  ['shared/cc-snapshots/', 'verbatim Claude Code changelog snapshots'],
  ['docs/site/lib/generated/cc-adoption-data.ts', 'generated from the per-release adoption ledger'],
  ['docs/site/lib/generated/lab-data.ts', 'generated from the frozen lab manifests'],
  ['shared/cc-support.json', 'dated owner-decision narrative in the reason field; the floor itself is read by the facts module'],
  ['orchestkit-demos/', 'Remotion demo compositions, each frozen at the release it was filmed for'],
  ['docs/site/lib/generated/pipeline-gallery-data.ts', 'demo prompt gallery, frozen with the demos it describes (no live generator)'],
  ['docs/ARCHITECTURE.md', 'snapshot pinned to a sha ("Read at <sha>", every tag is at that sha)'],
  ['docs/marketplace-submission.md', 'submission prep dated 2026-07-30, quotes the listing text as it was sent'],
  // Generated by scripts/_build-docs-generate.py, which computes each count from the tree on
  // every build; the build (not this scan) is what keeps them current.
  ['docs/site/content/docs/skills/by-category/', 'per-category totals computed from the tree by the docs build'],
  ['docs/site/content/docs/skills/reference-skills.mdx', 'reference-skill total computed from the tree by the docs build'],
  ['.github/workflows/', 'CI comments narrate dated incidents ("a 51-skill sweep", "was 163"); workflow edits need an operator allowlist'],
  // Fixtures: mock data and assertions that pin a frozen sample, never a live claim.
  ['tests/', 'test fixtures pin dated samples; the live claims they exercise are scanned in their own files'],
  [/(?:^|\/)__tests__\//, 'test fixtures pin dated samples'],
  ['.claude/agent-memory/', 'agent memory notes, dated'],
  // Copies and caches, not authored text.
  ['plugins/', 'byte copies assembled from src/ and manifests/ by npm run build'],
  // This gate's own sources name stale numbers on purpose, as fixtures.
  ['scripts/lib/count-literals.mjs', 'the literal detector documents its own examples'],
  ['tests/ci/test-docs-facts-agent-claims.mjs', 'fixtures with deliberately wrong counts'],
  ['tests/ci/test-stale-counts.mjs', 'fixtures with deliberately wrong counts'],
];

const TEXT_EXT = new Set(['.md', '.mdx', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.html', '.yml', '.yaml', '.sh', '.py', '.txt']);
const MAX_BYTES = 2_000_000;

// "46 agent runs" and "481 Agent calls" count eval runs and tool calls, not catalog members.
const NOUN_RE = /(?<![\w.#$/@:,-])(\d{1,4})\+?[ ](skills?|agents?|hooks?|commands?|wrappers?)\b(?!\s+(?:runs?|calls?)\b)/gi;
const STARTER_PATTERNS = [
  /\bstarter\s+(\d{1,3})\b(?!\.\d)/gi,
  /\b(\d{1,3})[ -]skill starter\b/gi,
  /\b(\d{1,3})\s+starter\b/gi,
  /\bstarter\b[^\n.]{0,24}?\b(\d{1,3})\s+skills\b/gi,
];

const FAMILIES = {
  skill: (k) => k === 'skills' || k.startsWith('skills.'),
  agent: (k) => k === 'agents' || k.startsWith('agents.') || k.startsWith('mcpGrant.') || k.startsWith('mcpOnly.'),
  hook: (k) => k === 'hooks' || k.startsWith('hooks.'),
  command: (k) => k === 'commands' || k === 'skills.invocable',
};
const TOTALS = { skill: 'skills', agent: 'agents', hook: 'hooks', command: 'commands' };

/** Replace what can hold a number that is not a claim, keeping column offsets. */
function scrubClaims(line) {
  const blank = (s) => ' '.repeat(s.length);
  return line
    .replace(/<!--ork:[\w.-]+-->\d+<!--\/ork-->/g, blank)
    .replace(/\]\([^)]*\)/g, blank)
    .replace(/\b(?:href|src|to)=("[^"]*"|'[^']*')/g, blank)
    .replace(/https?:\/\/\S+/g, blank)
    .replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, blank);
}

/** Facts to compare against: allowed values per noun family, the totals, the starter size. */
export function expectedFrom(flat, starterSize) {
  const allowed = {};
  for (const [noun, inFamily] of Object.entries(FAMILIES)) {
    allowed[noun] = new Set(Object.entries(flat).filter(([k]) => inFamily(k)).map(([, v]) => v));
  }
  const totals = Object.fromEntries(Object.entries(TOTALS).map(([n, k]) => [n, flat[k]]));
  return { allowed, totals, starter: starterSize };
}

/** The skills.sh starter size: the `-s` flags in docs/site/lib/host-installs.ts, or null. */
export function starterSizeOf(root) {
  const file = path.join(root, 'docs/site/lib/host-installs.ts');
  if (!existsSync(file)) return null;
  const m = readFileSync(file, 'utf8').match(/SKILLS_SH_STARTER\s*=\s*"([^"]+)"/);
  return m ? (m[1].match(/(?:^|\s)-s\s/g) ?? []).length : null;
}

/** Stale claims in one text. Returns [{ line, col, snippet, kind, value, want }]. */
export function staleClaimsInText(text, expect) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    if (IGNORE_WITH_REASON.test(raw)) return;
    const line = scrubClaims(raw);
    for (const m of line.matchAll(NOUN_RE)) {
      const value = Number(m[1]);
      if (value < MIN_CLAIM) continue;
      const noun = m[2].toLowerCase().replace(/s$/, '');
      const family = noun === 'wrapper' ? 'command' : noun;
      if (expect.allowed[family].has(value)) continue;
      out.push({ line: i + 1, col: m.index + 1, snippet: m[0], kind: family, value, want: expect.totals[family] });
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

function isExcluded(rel) {
  return EXCLUDED.some(([p]) => {
    if (p instanceof RegExp) return p.test(rel);
    return p.endsWith('/') ? rel.startsWith(p) || rel.includes(`/${p}`) : rel === p;
  });
}

/** Every readable text file under root that is not excluded: [relative path]. */
export function liveFiles(root) {
  const out = [];
  (function walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (!TOOL_DIRS.has(e.name) && !isExcluded(`${rel}/`)) walk(abs);
      } else if (e.isFile() && TEXT_EXT.has(path.extname(e.name)) && !isExcluded(rel) && statSync(abs).size <= MAX_BYTES) {
        out.push(rel);
      }
    }
  })(root);
  return out.sort();
}
