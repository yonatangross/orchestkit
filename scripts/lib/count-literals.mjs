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
// The floor: a reason whose first character is *, /, > or - is punctuation or the comment's own
// closer, not words. Read at the first marker of the line, the one the word check below reads,
// so a second marker cannot vouch for a malformed first one.
const REASON_START = /^docs-facts-ignore:\s*[^\s*/>-]/;

// A reason is words, not punctuation: `docs-facts-ignore: ""`, `: <reason>`, `: ...` and a
// one-word stub are malformed. The reason runs to the end of its comment (-->, --!>, */, }) or line.
const REASON_PLACEHOLDERS = new Set(['reason', 'why', 'todo', 'tbd', 'fixme', 'xxx', 'na', 'none', 'ignore', 'skip']);
/** The reason text of the first ignore marker on a line: null without a marker, '' when empty. */
export function ignoreReason(line) {
  const at = line.indexOf(IGNORE_MARKER);
  if (at < 0) return null;
  const rest = line.slice(at + IGNORE_MARKER.length);
  if (!rest.startsWith(':')) return '';
  return rest
    .slice(1)
    .split(/--!?>|\*\/|\}|<\//)[0]
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/[^A-Za-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/** True when the line's first marker has a reason that starts with text and has two or more real words. */
export function hasIgnoreReason(line) {
  const at = line.indexOf(IGNORE_MARKER);
  if (at < 0 || !REASON_START.test(line.slice(at))) return false;
  const reason = ignoreReason(line);
  if (!reason) return false;
  const words = reason.split(' ').filter((w) => /[A-Za-z]{2,}/.test(w) && !REASON_PLACEHOLDERS.has(w.toLowerCase()));
  return words.length >= 2;
}

const COUNT_NOUNS = new Set(['skill', 'skills', 'agent', 'agents', 'hook', 'hooks', 'event', 'events', 'entry', 'entries']);
const MODEL_TIERS = new Set(['opus', 'sonnet', 'haiku', 'inherit']);
// A unit word right after a number makes it a measure, not a count: "52 KB", "50 ms". The unit
// must be the counted noun itself (see unitModifies). "character" is not listed: a singular
// "14 character ..." is always an adjective, only "14 characters" counts characters.
const UNITS = new Set(['kb', 'mb', 'gb', 'ms', 's', 'sec', 'secs', 'second', 'seconds', 'min', 'mins', 'minute', 'minutes', 'hour', 'hours', 'day', 'days', 'token', 'tokens', 'line', 'lines', 'byte', 'bytes', 'char', 'chars', 'characters', 'percent', 'x']);
// Spelled-out units in the singular read as an adjective before a noun: "14 line agents".
const SINGULAR_UNITS = new Set(['second', 'minute', 'hour', 'day', 'token', 'line', 'byte', 'char']);
// A function word ends a noun phrase.
const FUNCTION_WORDS = new Set(['of', 'or', 'and', 'to', 'in', 'on', 'at', 'for', 'from', 'the', 'a', 'an', 'by', 'per', 'so', 'as', 'every', 'each', 'is', 'are', 'was', 'were', 'than', 'with']);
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

/**
 * True when the unit word toks[u] describes a catalog noun instead of being what is counted:
 * only plain words stand between it and a count word inside the window. A plural count noun is
 * needed after a singular unit, so "a 30 second hook timeout" (a timeout) stays a measure while
 * "14 line agents" (agents) is a count. After "characters" any count word will do.
 */
function unitModifies(line, toks, u) {
  const unit = toks[u].lower;
  const singular = SINGULAR_UNITS.has(unit);
  if (!singular && unit !== 'characters') return false;
  for (let j = u + 1; j < toks.length && j < u + FORWARD; j++) {
    const w = toks[j];
    if (w.kind !== 'word' || FUNCTION_WORDS.has(w.lower) || !/^[\s*_`-]+$/.test(line.slice(toks[j - 1].end, w.start))) return false;
    if (isCountWord(w) && (!singular || (COUNT_NOUNS.has(w.lower) && /s$/.test(w.lower)))) return true;
  }
  return false;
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
    if (next?.kind === 'word' && UNITS.has(next.lower) && !gap.trim() && !unitModifies(line, toks, i + 1)) return;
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
//   - `N skills|agents|hooks|commands|wrappers|rules`, one space or a hyphen after the number
//     ("14 skills", "a 14-skill plugin"), or `N <qualifier> <noun>` with a qualifier from
//     QUALIFIERS ("18 sonnet agents"); N may be spelled out ("fourteen agents"), and rules and
//     spelled-out counts are read in catalog phrasing only (see below);
//   - a table row whose label cell is a catalog noun and whose value cell is a bare number
//     ("| Skills | 14 |"), and a bare number under a catalog-noun column header;
//   - `starter N`, `N starter`, `starter ... N skills`: the skills.sh starter size.
//
// Every such count is a CLAIM, at any size, zero included (#5827 design pass after the r2, r3
// and r4 HOLDs: each round guessed which phrasings are claims and kept a size cutoff for the
// rest, and each round a natural phrasing sat in the gap). There is no size cutoff and no
// neutral bucket: unknown means claim. A count is exempt only when
//   - it is USAGE by the explicit list below (USAGE_BEFORE, USAGE_AFTER, the "all N" run scope,
//     and RUN_ROW for a Tier/Phase/Wave/Step row of a skill's own run docs), every phrase of
//     which has a case in tests/ci/test-stale-counts.mjs; or
//   - its line carries `docs-facts-ignore: <reason>` (two or more words; a malformed marker is
//     itself reported).
// A claim must equal the TOTAL of its noun. A subtotal is accepted only when the text names the
// subset with a qualifier from QUALIFIERS, near the claim, and then the number must equal that
// subset: "25 agents grant context7" passes while it is true; "25 agents" alone does not.
// Look-alikes that never count catalog members: a number after a product name is its version
// ("React 19 hooks"); "hook events", "hook ids", "hook processes", "hooks.json" are not hooks;
// "14 agent hooks" counts hooks of a kind, not agents; "46 agent runs" counts runs.
//
// Spelled-out counts and rule counts (#5850) are claims too, but only in catalog phrasing. Measured
// on the live tree before the limit: "fourteen agents" style words flagged 55 lines and `N rules`
// flagged 189, almost all ordinary prose ("two agents typing in one folder", "9 rules across 8
// categories" in a skill's own rule list). Those are not catalog claims, so a spelled-out count
// (two to ninety-nine, hyphen or space joined) and a rule count are read only when the text says
// what OrchestKit has: a product or plugin subject with ships, has, includes, contains, provides,
// bundles, exports and the like ("OrchestKit ships fourteen agents", "the plugin has 999 rules"),
// or a ship phrase after the noun ("999 rules ship with OrchestKit"). Digit counts of skills,
// agents, hooks and commands keep the stricter default above: every one is a claim. A rule with a
// word between number and noun ("26 deny rules", "7 routing rules") counts a kind of rule, not the
// catalog, and is never read.
//
// Also exempt: a number inside a URL, a link target, a date or an issue ref.
// ════════════════════════════════════════════════════════════════════════════

// A number right after one of these is a version: "React 19 hooks", "Node 24 skills".
const VERSIONED = /\b(?:react|node|python|vue|angular|ios|android|java|es|claude|opus|sonnet|haiku|next\.?js)\s*$/i;

// USAGE, the complete list: the words say how many run, are picked or are allowed, not how many
// exist. Add a phrase here only with a test case; anything not matched is a claim.
//   before the number: a bound (up to, at most, at least, no more than, fewer/less/more/greater
//     than, < > <= >=), a run verb (spawns, launches, dispatches, fans out to, runs, picks,
//     selects, loads, using), a ranking (top 5) or what is left of a run (remaining 6);
//   after the noun: how it runs (in parallel, at once, per run, across 3 phases), what it does in
//     the run (the agents it uses, 3 agents implementing, 6 agents evaluate, 3 agents
//     collaborated) or the run itself (a 7-agent fan-out, a 3-agent brainstorm, a 12-agent
//     ceiling).
const USAGE_BEFORE = /(?:\b(?:up\s+to|at\s+(?:most|least)|max(?:imum)?(?:\s+of)?|no\s+more\s+than|(?:fewer|less|more|greater)\s+than|spawn(?:s|ed|ing)?|launch(?:es|ed|ing)?|dispatch(?:es|ed|ing)?|fan(?:s|ned)?\s+out(?:\s+to)?|runs?|running|pick(?:s|ed)?|select(?:s|ed)?|load(?:s|ed)?|using|top|remaining)|[<>\u2264\u2265]=?)\s+(?:(?:the|its|their|a|another|only|just|all)\s+)*$/i;
const USAGE_AFTER = /^\s*(?:in\s+parallel|at\s+once|concurrently|in\s+flight|per\s+(?:run|pass|wave|task|turn|session|request|call|step|phase|batch|review|prompt|issue|pr)\b|across\s+\d+\s+(?:phases|waves|steps|stages|tiers|rounds|passes)\b|(?:it|they|that\s+it|which\s+it|this\s+skill|the\s+skill)\s+(?:uses?|spawns?|loads?|runs?|picks?|calls?|dispatches)\b|(?:are\s+)?(?:loaded|selected|spawned|dispatched|launched|running)\b|(?:implement(?:s|ed|ing)?|investigat(?:e|es|ed|ing)|review(?:s|ed|ing)?|evaluat(?:e|es|ed|ing)|validat(?:e|es|ed|ing)|collaborat(?:e|es|ed|ing))\b|(?:(?:read-only|parallel)\s+)*(?:fan-out|team|panel|swarm|brainstorm|pipeline|sweep|wave|pass|ceiling|cap|limit|budget)\b)/i;
// A number right after a step word is the step's label, not a count: "Phase 2 agents",
// "Tier 2 skill indexes", "(Phase 0 agents)".
const STEP_LABEL = /\b(?:phase|tier|stage|step|wave|round|level|pass)\s*$/i;
// A count next to the starter word is the skills.sh starter size, judged by STARTER_PATTERNS:
// "the starter 8 skills", "an 8-skill starter", "the starter (8 skills)".
const STARTER_BEFORE = /\bstarter\b[^\n.]{0,24}$/i;
const STARTER_AFTER = /^\s*starter\b/i;
// "all N" is a claim ("all 14 skills") unless the line scopes it to one run, mode or PR:
// "Launch ALL 5 agents", "| Full-stack | All 6 agents |", "all 6 skills in this PR".
const ALL_BEFORE = /\ball\s+$/i;
const RUN_SCOPE = /\b(?:launch(?:es|ed|ing)?|spawn(?:s|ed|ing)?|in\s+parallel|scope|full-stack|full\s+verification|(?:in\s+)?this\s+(?:PR|run|skill|wave|review|pass))\b/i;
// A heading or table row labelled by one step of a skill's run ("### Phase 4 (5 Agents)",
// "| Tier 2 | 4 agents |") counts what that step uses. Only in a skill's own docs (RUN_DOCS):
// elsewhere the same row is a claim.
// The same holds for a row of a skill's effort table ("| **high** | ... | 6 agents |") and of
// the setup skill's preset table ("| **lite** | 8 | 0 | all |"): each row is one way to run.
const RUN_ROW = /^\s*(?:#{1,6}\s+|\|\s*)(?:\*\*)?(?:(?:tier|phase|wave|step|stage|round|level|pass)\s+\d|(?:low|medium|high|xhigh|max|complete|standard|lite|hooks-only|monorepo)\b)/i;
// Catalog phrasing right next to one count: the product or a ship verb before it ("OrchestKit
// ships 14 agents", "ships up to 14 skills"), or a ship phrase right after its noun ("14 skills
// ship with OrchestKit", "14 agents in OrchestKit"). It governs that count only, and it beats
// the usage list and run rows: a bound or a Phase heading does not make a catalog total usage.
// The product or plugin as the subject of a verb that says what it has: "OrchestKit has 14 agents",
// "the ork plugin includes 999 rules". A bare "has" with any other subject is not catalog phrasing.
const CATALOG_SUBJECT = String.raw`(?:\borchestkit|\bork\b|\bthe\s+(?:ork\s+)?(?:plugin|catalog))(?:['\u2019]s)?`;
const CATALOG_HAS = String.raw`(?:(?:now|currently|also|already)\s+)?(?:has|have|includes?|contains?|provides?|offers?|carries|registers?|exports?)`;
const CATALOG_BEFORE = new RegExp(String.raw`(?:\borchestkit(?:['\u2019]s)?|\bship(?:s|ped|ping)?|\bbundl(?:es|ed)|${CATALOG_SUBJECT}\s+${CATALOG_HAS})\s+(?:(?:with|the|its|a|all|only|just|up\s+to|at\s+(?:most|least)|over|about|around)\s+)*$`, 'i');
const CATALOG_AFTER = /^\s*(?:(?:are\s+|is\s+)?(?:ship(?:s|ped)?|bundled|included)\b|(?:in|with|from)\s+(?:orchestkit|the\s+(?:ork\s+)?(?:plugin|catalog))\b)/i;
const RUN_DOCS = /^(?:src\/skills\/|docs\/site\/content\/docs\/reference\/skills\/|docs\/site\/content\/docs\/skills\/spotlights\/)/;

/**
 * 'usage' or 'claim' for the count at [start, end) of a scrubbed line; `rel` is the file's
 * repo-relative path (RUN_ROW applies only in a skill's own docs). "all N" goes by its line;
 * otherwise usage wins, so "has up to 14 agents per run" stays usage. There is no third answer.
 */
export function claimKind(line, start, end, raw = line, rel = '') {
  const before = line.slice(0, start);
  const after = line.slice(end);
  // Catalog phrasing that governs THIS count makes it a claim, whatever else the line says:
  // "Up to 14 skills ship with OrchestKit", "## Phase 2: OrchestKit ships 14 agents".
  if (CATALOG_BEFORE.test(before) || CATALOG_AFTER.test(after)) return 'claim';
  if (ALL_BEFORE.test(before)) return RUN_SCOPE.test(clauseAround(line, start, end)) ? 'usage' : 'claim';
  if (USAGE_BEFORE.test(before) || USAGE_AFTER.test(after)) return 'usage';
  if (RUN_DOCS.test(rel) && RUN_ROW.test(raw)) return 'usage';
  return 'claim';
}

/** The clause holding [start, end): a table row whole, prose from the previous . ; ! ? to the next. */
function clauseAround(line, start, end) {
  if (/^\s*\|/.test(line)) return line;
  const head = line.slice(0, start);
  const from = Math.max(head.lastIndexOf('. '), head.lastIndexOf('; '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  const tail = line.slice(end).search(/[.;!?](?:\s|$)/);
  return line.slice(Math.max(from, 0), tail < 0 ? line.length : end + tail);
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
    if (key === 'references') out.push({ key, families: ['skill'], re: /\breference\b/i });
    else if (key === 'skills.invocable') out.push({ key, families: ['skill', 'command'], re: /\b(?:user-)?invocable\b|\bslash commands?\b/i });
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
  // Flattened copies: each joins its source's lines into one JSON string, so a line-scoped usage
  // rule (an effort-table row, a Phase heading) cannot see its line. The sources are scanned.
  ['docs/site/lib/generated/skill-content-data.ts', 'generated from src/skills by scripts/generate-docs-data.js; the source files are scanned line by line', 'docs/site/lib/generated/skill-content-data.ts'],
  ['docs/site/lib/generated/search-suggest-index.ts', 'page headings generated from docs/site/content by gen-search-suggest-index.mjs; the source pages are scanned', 'docs/site/lib/generated/search-suggest-index.ts'],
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
  ['design/ascii-design-system.md', 'implementation plan pinned to main @ 38e276510 (v7.83.2), frozen at that plan', 'design/ascii-design-system.md'],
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

// One word may stand between the number and the noun ("ships 14 core skills", "22 of 36 ork
// agents"); a function word or a unit there means the number is not the noun's count
// ("a 404 so agents", "the 5 s hook timeout"). A hyphen joins the number to the noun only
// ("a 14-skill plugin"; "a 3-phase skill" is not a count).
// A spelled-out singular unit stops only a singular noun ("a 90 character command", "the 30
// second hook timeout"); before a plural noun it is an adjective ("14 character agents").
const MIDDLE_STOP = [...FUNCTION_WORDS, ...[...UNITS].filter((u) => !SINGULAR_UNITS.has(u))];
const SINGULAR_MEASURE = `(?:${[...SINGULAR_UNITS, 'character'].join('|')})[ ](?:skill|agent|hook|command|wrapper)\\b`;
// "5 parallel agents", "3 background agents": the word says the count runs at once (usage).
const RUN_MIDDLE = /^(?:parallel|concurrent|simultaneous|background)$/i;
// "14 useState hooks": React hooks, not plugin hooks.
const REACT_HOOK = /^use[A-Z]/;
const CATALOG_NOUN = /^(?:skills?|agents?|hooks?|commands?|wrappers?)$/i;
const W_ONES = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const W_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const W_TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
// "fourteen" is 14, "forty-two" and "forty two" are 42. "one" is a word of ordinary prose, not a count.
const WORD_VALUE = new Map();
W_ONES.forEach((w, i) => WORD_VALUE.set(w, i + 2));
W_TEENS.forEach((w, i) => WORD_VALUE.set(w, i + 10));
W_TENS.forEach((t, i) => {
  WORD_VALUE.set(t, (i + 2) * 10);
  ['one', ...W_ONES].forEach((o, j) => WORD_VALUE.set(`${t}-${o}`, (i + 2) * 10 + j + 1));
});
const NUM_WORD = `(?:(?:${W_TENS.join('|')})(?:[- ](?:one|${W_ONES.join('|')}))?|${W_TEENS.join('|')}|${W_ONES.join('|')})`;
/** The value of a matched count: digits, or a spelled-out number from two to ninety-nine. */
function countValue(text) {
  return WORD_VALUE.get(text.toLowerCase().replace(/ /g, '-')) ?? Number(text.replace(/,/g, ''));
}
const NOUN_RE = new RegExp(String.raw`(?<![\w.#$/@:,-])(\d{1,3}(?:,\d{3})+|\d+|${NUM_WORD}\b)\+?(?:-|[ ](?:(${INNER_QUALIFIER})[ ]|(?!(?:${MIDDLE_STOP.join('|')})[ ]|${SINGULAR_MEASURE})([A-Za-z][\w-]*)[ ])?)(skills?|agents?|hooks?|commands?|wrappers?|rules?)\b(?![.\/-]\w)(?!\s+(?:events?|ids?|process(?:es)?|outputs?|hooks?)\b)`, 'gi');
// "46 agent runs", "481 Agent calls", "15 skill pages", "3 agent spawns", "13 command prefixes": a singular noun
// before one of these counts that thing, not catalog members.
const RUNS_OR_CALLS = /^\s+(?:runs?|calls?|pages?|entry|entries|prefix(?:es)?|batch(?:es)?|indexes|indices|invocations?|spawns?|sessions?|rows?)\b/i;

// A history section of a live markdown file is history, like CHANGELOG.md: each entry was true
// at its date. It runs from its heading to the next heading of the same or a higher level.
// The heading must BE the section's name ("## Registry changelog (archived ...)", "## What's
// New", "## OrchestKit Version History", "## Release notes"), not merely contain the word:
// "## How to read the changelog" is not history, and a shell comment
// "# Generate changelog timeline data" is not a heading at all (only markdown has headings).
const CHANGELOG_HEADING = /^(#{1,6})\s+(?:[\w-]+\s+)?(?:changelog|release\s+(?:notes|history)|version\s+history|what['\u2019]?s\s+new)\s*(?:\([^)]*\)\s*)?:?\s*$/i;
// '' is a bare text with no file (the detector's table tests), read as markdown.
const MARKDOWN = /(?:^|\.(?:md|mdx|markdown))$/i;

// Regions a generator writes from the tree and a test pins, so the scan does not read them:
// [start, end, reason, files]. A region counts only in the files its pinning test reads; the
// same markers anywhere else are read like any other line.
export const GENERATED_REGIONS = [
  [/compat-table:start/, /compat-table:end/, 'host compatibility table, built from the pack manifests by scripts/stamp-compat-table.js and pinned by tests/unit/test-compat-table.mjs', ['README.md', 'docs/site/content/docs/guides/orchestkit-on-pi-codex-cursor.mdx']],
];
const STARTER_PATTERNS = [
  /\bstarter\s+(\d{1,3})\b(?!\.\d)/gi,
  // With the noun after the number, any width ("an 10000-skill starter"); without it, a
  // four-digit number next to "starter" is a year ("a starter 2026 note").
  /\b(\d+)[ -]skill starter\b/gi,
  /\b(\d{1,3})\s+starter\b/gi,
  /\bstarter\b[^\n.]{0,24}?\b(\d+)\s+skills\b/gi,
];

const TOTALS = { skill: 'skills', agent: 'agents', hook: 'hooks', command: 'commands', rule: 'rules' };

/** Replace what can hold a number that is not a claim. */
function scrubClaims(line) {
  const blank = (s) => ' '.repeat(s.length);
  return line
    .replace(/<!--ork:[\w.-]+-->\d+<!--\/ork-->/g, blank)
    .replace(/\b(?:href|src|to)=("[^"]*"|'[^']*')/g, blank)
    .replace(/https?:\/\/[^\s"'<>)\]]+/g, blank)
    .replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, blank);
}

const INLINE_TAG = /<\/?(?:code|strong|em|b|i|u|s|span|mark|kbd|a|abbr|sup|sub|tt|var|samp)\b[^>]*>/gi;
/** Inline HTML tags off, repeated until none is left: removing one tag can join the halves of another. */
function stripInlineTags(text) {
  let before;
  let after = text;
  do {
    before = after;
    after = before.replace(INLINE_TAG, '');
  } while (after !== before);
  return after;
}

/**
 * Inline formatting off: a link keeps its text, inline HTML tags, backticks and emphasis
 * markers go, so `999` agents, **999** agents and [999 agents](u) all read "999 agents".
 * Snake_case identifiers keep their underscores.
 */
export function plainText(line) {
  const linkless = line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1');
  return stripInlineTags(linkless)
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

/** The trimmed cells of a markdown table row, or null when the line is not one. */
function tableCells(line) {
  if (!/^\s*\|/.test(line)) return null;
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}
// A cell that is only a count: "14", "14+".
const BARE_NUMBER = /^(\d{1,3}(?:,\d{3})+|\d+)\+?$/;
const CELL_NOUN = new RegExp(String.raw`^(?:[^\w\s]+\s*)?(?:(${INNER_QUALIFIER})\s+)?(skills?|agents?|hooks?|commands?|wrappers?)$`, 'i');
/** { family, inner } when a cell names a catalog noun and nothing else ("Skills", "Sonnet agents"). */
function cellNoun(cell) {
  const m = cell.match(CELL_NOUN);
  if (!m) return null;
  const noun = m[2].toLowerCase().replace(/s$/, '');
  return { family: noun === 'wrapper' ? 'command' : noun, inner: m[1] };
}

// Cheap tests that decide whether the patterns below can match at all. Every pattern needs a digit
// or, for a spelled-out count, a number word, and plainText and scrubClaims only remove or blank
// characters, so a raw line with neither holds no count. Most lines stop here, which keeps the
// every-file scan fast.
const HAS_DIGIT = /\d/;
const HAS_NOUN = /skill|agent|hook|command|wrapper|rule/i;
// A spelled-out count needs a number word, so a line with neither a digit nor a number word stops
// at the first test below and never has its plain text built. Most lines stop at the digit test.
const HAS_NUMWORD = new RegExp(String.raw`\b${NUM_WORD}\b`, 'i');
const HAS_STARTER = /starter/i;

/** One line that is read. Its plain text is worked out on first use: most lines never need it. */
class Row {
  #line = null;
  constructor(raw, exempt, prose) {
    this.raw = raw;
    this.exempt = exempt;
    this.prose = prose;
  }
  get line() {
    this.#line ??= scrubClaims(plainText(this.raw));
    return this.#line;
  }
}

/**
 * Stale claims and malformed ignore markers in one text. `rel` is the file's repo-relative path
 * (RUN_ROW usage applies only in a skill's own docs).
 * Returns [{ line, col, snippet, kind, value, want, subset? }]; kind 'marker' is a marker
 * without a substantive reason.
 */
export function staleClaimsInText(text, expect, rel = '') {
  const out = [];
  const markdown = MARKDOWN.test(rel);
  const raws = text.split('\n');
  // Pass 1: which lines are read, each one's plain text, and markers. A line in a history
  // section (markdown only) or in a generated region (only in the files its test pins) is null.
  const rows = new Array(raws.length).fill(null);
  let region = null; // the end pattern of the generated region the line is in
  let history = 0; // the heading level of the history section the line is in, 0 outside
  let fence = null;
  raws.forEach((raw, i) => {
    if (history) {
      const h = raw.match(/^(#{1,6})\s/);
      if (!h || h[1].length > history) return;
      history = 0;
    }
    const log = markdown && !fence ? raw.match(CHANGELOG_HEADING) : null;
    if (log) {
      history = log[1].length;
      return;
    }
    if (region) {
      if (region.test(raw)) region = null;
      return;
    }
    const opens = GENERATED_REGIONS.find(([start, , , files]) => files.includes(rel) && start.test(raw));
    if (opens) {
      region = opens[1];
      return;
    }
    const f = markdown ? raw.match(/^\s*(```+|~~~+)/) : null;
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
    }
    const reason = ignoreReason(raw);
    const exempt = reason !== null && hasIgnoreReason(raw);
    if (reason !== null && !exempt) {
      out.push({ line: i + 1, col: raw.indexOf(IGNORE_MARKER) + 1, snippet: raw.slice(raw.indexOf(IGNORE_MARKER)).slice(0, 60).trim(), kind: 'marker', value: null, want: null });
    }
    rows[i] = new Row(raw, exempt, Boolean(markdown && !fence && !f && raw.trim()));
  });
  // Lines a and a+1 are one paragraph (markdown prose, a+1 starts no new block): a count wrapped
  // across the break ("ships 14" / "core skills.") is read as one line.
  const joined = (a) => {
    const x = rows[a];
    const y = rows[a + 1];
    return Boolean(x && y && x.prose && y.prose && !/^\s*(?:\||#)/.test(x.raw) && !BLOCK_START.test(y.raw));
  };

  // Pass 2: claims.
  let header = null; // the cells of the current table's header row, once its separator is seen
  let prevRow = null;
  rows.forEach((row, i) => {
    if (!row) {
      header = null;
      prevRow = null;
      return;
    }
    const { raw, exempt } = row;
    // Table state: the header row is the row right above a |---| separator.
    const cells = raw.includes('|') ? tableCells(row.line) : null;
    if (!cells) {
      header = null;
      prevRow = null;
    } else if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) {
      header = prevRow;
      prevRow = null;
      return;
    } else {
      prevRow = cells;
    }
    if (exempt || !(HAS_DIGIT.test(raw) || HAS_NUMWORD.test(raw))) return;
    const { line } = row;
    const claim = (col, snippet, value, family, inner, context) => {
      const verdict = judge(expect, family, value, inner, context);
      if (verdict) out.push({ line: i + 1, col, snippet, kind: family, value, ...verdict });
    };
    // The paragraph around this line; a count is this line's when its number starts here.
    const prefix = joined(i - 1) ? `${rows[i - 1].line} ` : '';
    const text = `${prefix}${line}${joined(i) ? ` ${rows[i + 1].line}` : ''}`;
    const from = prefix.length;
    const to = from + line.length;
    for (const m of HAS_NOUN.test(text) ? text.matchAll(NOUN_RE) : []) {
      if (m.index < from || m.index >= to) continue;
      const value = countValue(m[1]);
      const middle = m[3];
      const noun = m[4].toLowerCase().replace(/s$/, '');
      const family = noun === 'wrapper' ? 'command' : noun;
      const end = m.index + m[0].length;
      const before = text.slice(0, m.index);
      // A spelled-out count and a rule count are claims only in catalog phrasing (see the header).
      if (/^[a-z]/i.test(m[1]) || family === 'rule') {
        if (family === 'rule' && (middle || m[2])) continue;
        if (!CATALOG_BEFORE.test(before) && !CATALOG_AFTER.test(text.slice(end))) continue;
      }
      if (VERSIONED.test(before) || STEP_LABEL.test(before)) continue;
      if (STARTER_BEFORE.test(before) || STARTER_AFTER.test(text.slice(end))) continue;
      // Every count is a claim unless the usage list says otherwise; size decides nothing.
      if (claimKind(text, m.index, end, raw, rel) === 'usage') continue;
      if (middle && (RUN_MIDDLE.test(middle) || REACT_HOOK.test(middle) || /^starter$/i.test(middle))) continue;
      if (!/s$/i.test(m[4]) && RUNS_OR_CALLS.test(text.slice(end))) continue;
      const context = text.slice(Math.max(0, m.index - QUALIFIER_REACH), end + QUALIFIER_REACH);
      // "14 agent hooks", "3 command skills": a catalog noun in the middle names a kind of the
      // last noun, judged like a qualifier (a subset only when it names a fact).
      claim(m.index - from + 1, m[0], value, family, m[2] ?? (middle && CATALOG_NOUN.test(middle) ? middle : undefined), context);
    }
    // A table states a count with the noun in another cell: "| Skills | 14 |" (row label) or a
    // bare number under a "Skills" column header, in any column, the first one included.
    if (cells && !(RUN_DOCS.test(rel) && RUN_ROW.test(raw))) {
      const label = cellNoun(cells[0]);
      cells.forEach((c, j) => {
        const n = c.match(BARE_NUMBER);
        if (!n) return;
        const by = (j > 0 ? label : null) ?? (header && header !== cells ? cellNoun(header[j] ?? '') : null);
        if (!by) return;
        claim(line.indexOf(c) + 1, `${j > 0 && label ? cells[0] : header[j]} | ${c}`, Number(n[1].replace(/,/g, '')), by.family, by.inner, line);
      });
    }
    if (expect.starter != null && HAS_STARTER.test(line)) {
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
  return out.sort((a, b) => a.line - b.line || a.col - b.col);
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

const HEAD_BYTES = 8000;
/** The first 8000 bytes of a file. */
function headOf(abs) {
  const fd = openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    return buf.subarray(0, readSync(fd, buf, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/** Binary by content, the way git decides: a NUL byte in the first 8000 bytes. */
function isBinary(head) {
  return head.includes(0);
}

/**
 * The scan set: { files, texts, oversized, binary }. files are the text files to read and texts
 * their content by path (each file is opened once); oversized are text files above MAX_BYTES
 * (reported, not read); binary is how many were binary by content.
 */
export function scanTree(root) {
  const files = [];
  const texts = new Map();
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
    const bytes = st.size > MAX_BYTES ? headOf(abs) : readFileSync(abs);
    if (isBinary(bytes.subarray(0, HEAD_BYTES))) {
      binary++;
      continue;
    }
    if (st.size > MAX_BYTES) {
      oversized.push({ rel, size: st.size });
      continue;
    }
    files.push(rel);
    texts.set(rel, bytes.toString('utf8'));
  }
  return { files: files.sort(), texts, oversized, binary };
}

/** The text files the scan reads: [relative path]. */
export function liveFiles(root) {
  return scanTree(root).files;
}
