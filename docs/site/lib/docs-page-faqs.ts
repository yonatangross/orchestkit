// FAQPage data for docs pages that show a visible FAQ. The page body is MDX, so
// the same strings are written there as headings and paragraphs;
// __tests__/glyph-spotlight.test.ts fails if the two drift. Plain text only.

import type { Faq } from "@/components/structured-data";

export const GLYPH_FAQS: readonly Faq[] = [
	{
		question: "What is Glyph?",
		answer:
			"Glyph is a skill in OrchestKit that makes a coding agent draw its answer as ASCII art with a small set of emojis, with the verdict first and one render per reply.",
	},
	{
		question: "Is Glyph free?",
		answer:
			"Yes. Glyph is part of OrchestKit, which is open source under the MIT license. No account is needed.",
	},
	{
		question: "Which coding agents can use Glyph?",
		answer:
			"OrchestKit documents an install path for Claude Code, Cursor, Codex, Devin, OpenCode, Muse Code, Pi and Antigravity.",
	},
	{
		question: "Can I install Glyph without the rest of OrchestKit?",
		answer:
			"Yes, through skills.sh: npx skills add yonatangross/orchestkit -s glyph. The Claude Code, Cursor, Codex, Devin and Pi installs bring Glyph inside a larger OrchestKit package.",
	},
	{
		question: "Does Glyph create files?",
		answer:
			"A normal Glyph answer stays in the chat reply. It makes a page when you ask for one, when the drawing is too large for a reply, or when you ask it to triage open issues.",
	},
	{
		question: "Where is the official Glyph source?",
		answer:
			"In the OrchestKit repository on GitHub, at github.com/yonatangross/orchestkit in the folder src/skills/glyph.",
	},
];

/** Docs slug path (no leading /docs/) to the FAQ that page shows. */
export const DOCS_PAGE_FAQS: Readonly<Record<string, readonly Faq[]>> = {
	"skills/spotlights/glyph": GLYPH_FAQS,
};
