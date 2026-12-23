// Search result copy for docs pages: the <title> and meta description a search
// engine shows. Kept as pure functions so the limits are unit tested.
//
// Limits (orchestkit.dev SEO gaps, rows 8 and 9): a title runs 30 to 60
// characters and says what the page is, not just its name; a description runs
// 140 to 160 characters and carries a concrete number. A page that set its own
// `seoTitle` or an in-range description keeps it.

import { COUNTS, SITE } from "@/lib/constants";

export const TITLE_MIN = 30;
export const TITLE_MAX = 60;
export const DESC_MIN = 140;
export const DESC_MAX = 160;

const SUFFIX = ` | ${SITE.name}`;

type Kind = "skill" | "agent" | "doc";

function kindOf(slug: readonly string[]): Kind {
	// /docs/reference/skills/<name> and /docs/reference/agents/<name>, including
	// the companion pages of a split skill (<name>/rules and so on).
	if (slug[0] === "reference" && slug.length >= 3) {
		if (slug[1] === "skills") return "skill";
		if (slug[1] === "agents") return "agent";
	}
	return "doc";
}

// The longest form of a title that fits beside the brand suffix: first without
// its parentheticals (a "part 1 of 3" tag stays, it tells pages apart), then
// without leading "Parent: " segments, and last cut at a word boundary.
function fitTitle(title: string): string {
	const budget = TITLE_MAX - SUFFIX.length;
	const plain = title.replace(/`/g, "");
	const bare = plain.replace(/\s*\((?!part )[^)]*\)/g, "").trim();
	const segments = bare.split(": ");
	const forms = [plain, bare, ...segments.map((_, i) => segments.slice(i + 1).join(": "))];
	const whole = forms.find((f) => f && f.length <= budget);
	if (whole) return whole;
	const last = segments[segments.length - 1];
	return last
		.slice(0, budget + 1)
		.replace(/\s+\S*$/, "")
		.replace(/(\s+(and|or|the|a|of|to|under|for|with))+$/i, "")
		.replace(/[,:;(-]+$/, "")
		.slice(0, budget);
}

/** The full <title> for a docs page, suffix included. */
export function docsSearchTitle(
	slug: readonly string[],
	title: string,
	seoTitle?: string,
): string {
	if (seoTitle) return seoTitle;
	// These standalone headings already describe the check (#5904).
	if (slug.length === 5 && slug.slice(0, 4).join("/") === "reference/skills/doctor/references" &&
		["skill-preapproval", "mcp-pinning-check"].includes(slug[4])) {
		title = title.replace(/^Doctor: /, "");
	}
	const kind = kindOf(slug);
	// A file page under a split skill (<name>/references/<file>) has a title of
	// its own; appending its path only repeated it and ran past the limit.
	const sub = slug.length === 4 ? ` ${slug[3]}` : "";
	const candidates =
		kind === "skill" && slug.length > 4
			? [title]
			: kind === "skill"
			? [
					`${title}${sub} skill for AI coding agents`,
					`${title}${sub} skill for coding agents`,
					`${title}${sub} skill`,
				]
			: kind === "agent"
				? [
						`${title} agent for AI coding tools`,
						`${title} subagent`,
					]
				: [title];
	for (const c of candidates) {
		const full = `${c}${SUFFIX}`;
		if (full.length <= TITLE_MAX) return full;
	}
	return `${fitTitle(candidates[candidates.length - 1])}${SUFFIX}`;
}

function inRange(text: string): boolean {
	return text.length >= DESC_MIN && text.length <= DESC_MAX && /[0-9]/.test(text);
}

// A sentence ends at ., ! or ? followed by whitespace. Splitting on the
// terminator alone cut "skills.sh" in two, and the install page's meta
// description began with the fragment "sh." (audit 2026-12-04).
function sentences(text: string): string[] {
	return text
		.replace(/\s+/g, " ")
		.trim()
		.split(/(?<=[.!?])\s+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

/** The meta description for a docs page: 140 to 160 characters with a number. */
export function docsSearchDescription(
	slug: readonly string[],
	description: string | undefined,
): string {
	const raw = (description ?? "").replace(/\s+/g, " ").trim();
	if (inRange(raw)) return raw;
	const kind = kindOf(slug);
	const tail =
		kind === "skill"
			? `One of ${COUNTS.skills} ${SITE.name} skills.`
			: kind === "agent"
				? `One of ${COUNTS.agents} ${SITE.name} agents.`
				: `${SITE.name}: ${COUNTS.skills} skills, ${COUNTS.agents} agents, ${COUNTS.hooks} optional hooks.`;
	const fillers = [
		"Free and open source.",
		"MIT licensed.",
		"Install once, use it in every project.",
		"Works in Claude Code, Cursor and Codex.",
		// Short last resort: a short description that no longer starts
		// mid-word ("3 added", "json resolves") lost the length the fragment
		// gave it, and the longer fillers above overshoot 160.
		"Runs in Claude Code.",
	];
	const join = (parts: string[]) => parts.join(" ");

	// Routing lines ("Not for ...") help the model pick a skill; they are not
	// search copy, so they are dropped first.
	const pool = sentences(raw).filter((s) => !/^not for\b/i.test(s));
	const body: string[] = [];
	for (const s of pool) {
		if (join([...body, s, tail]).length <= DESC_MAX) body.push(s);
		else break;
	}
	if (body.length === 0 && pool.length > 0) {
		// One sentence longer than the budget: cut it at a word boundary.
		const budget = DESC_MAX - tail.length - 5;
		const cut = pool[0].slice(0, budget).replace(/\s+\S*$/, "").replace(/[,:;]$/, "");
		body.push(`${cut}...`);
	} else if (body.length < pool.length && join([...body, tail]).length < DESC_MIN) {
		// The next sentence did not fit whole, and what fits is under the
		// minimum: take a word-boundary excerpt of it rather than drop it.
		// Keeping "3.1" and "Gen-4.5" whole made sentences longer, so the
		// whole-sentence packer stopped early (Multimodal LLM fell to 127).
		const budget = DESC_MAX - join([...body, tail]).length - 1 - 3;
		const cut = pool[body.length].slice(0, budget).replace(/\s+\S*$/, "").replace(/[,:;(]$/, "");
		if (cut.length > 0) body.push(`${cut}...`);
	}
	let out = join([...body, tail]);
	for (const f of fillers) {
		if (out.length >= DESC_MIN) break;
		if (join([out, f]).length <= DESC_MAX) out = join([out, f]);
	}
	return out;
}
