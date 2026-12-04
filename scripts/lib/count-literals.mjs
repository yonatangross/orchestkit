/**
 * count-literals.mjs: find hand-typed component counts in markdown and MDX.
 *
 * The rule is lexical, never grammatical. A bare integer is a count literal when a count noun
 * (skill, agent, hook, event) sits within three word tokens after it or two before it, or a
 * model tier (opus, sonnet, haiku, inherit) sits within three word tokens after it. No sentence,
 * clause, table-row or subject parsing: that is what failed in #5535 (six review rounds) and
 * #5558 (three more shapes). A governed page states no such literal at all; it renders a fact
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
 */

export const IGNORE_MARKER = 'docs-facts-ignore';
const IGNORE_WITH_REASON = /docs-facts-ignore:\s*[^\s*/>-][^*/>]*/;

const COUNT_NOUNS = new Set(['skill', 'skills', 'agent', 'agents', 'hook', 'hooks', 'event', 'events']);
const MODEL_TIERS = new Set(['opus', 'sonnet', 'haiku', 'inherit']);
// A unit word right after a number makes it a measure, not a count: "52 KB", "50 ms".
const UNITS = new Set(['kb', 'mb', 'gb', 'ms', 's', 'sec', 'secs', 'second', 'seconds', 'min', 'mins', 'minute', 'minutes', 'hour', 'hours', 'day', 'days', 'token', 'tokens', 'line', 'lines', 'byte', 'bytes', 'char', 'chars', 'percent', 'x']);
const FORWARD = 3;
const BACKWARD = 2;

// Tokens: words and digit runs (with thousands separators and dotted tails kept whole so a
// version or decimal is one token and can be skipped).
const TOKEN = /[A-Za-z][A-Za-z0-9]*|\d+(?:,\d{3})*(?:\.\d+)*/g;

/** Blank everything on a line that can never hold a governed literal. Keeps column offsets. */
function scrub(line) {
  const blank = (s) => ' '.repeat(s.length);
  return line
    .replace(/<!--ork:[\w.-]+-->\d+<!--\/ork-->/g, (s) => ' STAMPED' + blank(s).slice(8))
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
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

/**
 * Literals on one line, already known to be outside a code fence.
 * Returns [{ col, value, noun, snippet }].
 */
export function literalsInLine(rawLine) {
  if (IGNORE_WITH_REASON.test(rawLine)) return [];
  const line = scrub(rawLine);
  const toks = tokenize(line);
  // An ordered-list marker ("1. Check which hook") is a position, not a count.
  const listMarker = /^\s*\d+[.)]\s/.test(line);
  const out = [];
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
    let hit = null;
    for (let j = i + 1; j <= Math.min(i + FORWARD, toks.length - 1) && !hit; j++) {
      const w = toks[j];
      if (w.kind === 'word' && !w.inPath && (COUNT_NOUNS.has(w.lower) || MODEL_TIERS.has(w.lower))) hit = w;
    }
    for (let j = i - 1; j >= Math.max(0, i - BACKWARD) && !hit; j--) {
      const w = toks[j];
      if (w.kind === 'word' && !w.inPath && COUNT_NOUNS.has(w.lower)) hit = w;
    }
    if (hit) {
      const from = Math.min(t.start, hit.start);
      const to = Math.max(t.end, hit.end);
      out.push({ col: t.start + 1, value: Number(t.text.replace(/,/g, '')), noun: hit.lower, snippet: rawLine.slice(from, to) });
    }
  });
  return out;
}

/**
 * Literals in a whole file. Fenced code blocks (``` or ~~~) are skipped; frontmatter is scanned
 * (MDX components do not run there, so a count in a title or description must be reworded).
 * Returns [{ line, col, value, noun, snippet, kind }], kind 'literal' or 'bare-marker'.
 */
export function literalsInText(text) {
  const out = [];
  let fence = null;
  text.split('\n').forEach((raw, i) => {
    const f = raw.match(/^\s*(```+|~~~+)/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    if (raw.includes(IGNORE_MARKER) && !IGNORE_WITH_REASON.test(raw)) {
      out.push({ line: i + 1, col: raw.indexOf(IGNORE_MARKER) + 1, value: null, noun: null, snippet: IGNORE_MARKER, kind: 'bare-marker' });
      return;
    }
    for (const l of literalsInLine(raw)) out.push({ line: i + 1, ...l, kind: 'literal' });
  });
  return out;
}
