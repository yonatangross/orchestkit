import { SITE } from "@/lib/constants";
import { SCHEMA_MAP_URL } from "@/lib/schema-feeds";

// Custom robots.txt route (replaces the app/robots.ts metadata convention, which
// cannot emit arbitrary directives). Tiered stance (2026-07-08, orank fix
// applied): OrchestKit WANTS named, accountable AI companies with a real
// product (search, assistant, or opt-in model training) to crawl and train on
// its docs — those stay explicitly allowed with ai-train=yes, including
// crawlers whose sole purpose IS training (GPTBot, Google-Extended,
// Applebot-Extended). What's blocked is different in kind, not degree:
// third-party bulk-scrape aggregators with no accountable product behind them
// (CCBot = Common Crawl, resold to unknown downstream buyers; Bytespider =
// ByteDance's crawler, widely blocked for ignoring crawl-rate limits).
//
// `schemamap:` is the NLWeb Schema Feeds discovery directive (SCHEMA_SPEC.md
// section 3). It was a comment from 2026-12-09, because Lighthouse's robots.txt
// audit reports it as "Unknown directive" (SEO 92, 1 error) while the old map
// listed no real feeds. It is a directive again since /schema-map.xml lists
// genuine schema.org JSON Lines feeds: a Schema Feeds consumer reads only the
// directive, and RFC 9309 crawlers skip the line. Known cost: that one
// Lighthouse robots.txt error.
export const revalidate = false;

// Named AI crawlers we explicitly welcome — search, assistant, or opt-in
// training, all from an accountable company with a real product. Listing them
// by name (each with Allow: /) is the discoverability signal orank rewards.
const AI_BOTS = [
	"GPTBot",
	"ChatGPT-User",
	"OAI-SearchBot",
	"ClaudeBot",
	"Claude-User",
	"Claude-SearchBot",
	"Google-Extended",
	"PerplexityBot",
	"Perplexity-User",
	"Applebot-Extended",
	"meta-externalagent",
];

// Third-party bulk-scrape aggregators — blocked, not welcomed. Distinct from
// AI_BOTS above; do not merge the two lists.
const BLOCKED_BOTS = ["CCBot", "Bytespider"];

export function GET() {
	// The site-wide Content-Signal sits inside the `*` group. A robots.txt rule
	// belongs to the group above it until the next User-agent line, so the
	// signal placed at the end of the file used to land in the Bytespider
	// group and left `*` with none.
	const lines: string[] = [
		"User-agent: *",
		"Allow: /",
		"# Content Signals: https://contentsignals.org/",
		"Content-Signal: ai-train=yes, search=yes, ai-input=yes",
		"",
		"# OrchestKit is open source (MIT) and welcomes named AI crawlers explicitly.",
	];

	for (const bot of AI_BOTS) {
		lines.push("", `User-agent: ${bot}`, "Allow: /");
	}

	lines.push(
		"",
		"# Third-party bulk-scrape aggregators are blocked, not welcomed.",
	);
	for (const bot of BLOCKED_BOTS) {
		lines.push(
			"",
			`User-agent: ${bot}`,
			"Disallow: /",
			"Content-Signal: ai-train=no, search=no, ai-input=no",
		);
	}

	lines.push(
		"",
		`Sitemap: ${SITE.domain}/sitemap.xml`,
		`schemamap: ${SCHEMA_MAP_URL}`,
		"",
	);

	return new Response(lines.join("\n"), {
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
		},
	});
}
