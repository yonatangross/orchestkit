// Schema Feeds (NLWeb SCHEMA_SPEC.md v0.1, github.com/nlweb-ai/website): the
// site's schema.org JSON-LD as JSON Lines, so a consumer reads it in two files
// instead of crawling ~270 pages.
//
// Spec section 7.1 says a feed MUST match the markup on the pages. Each node
// here is built by the same function the page renders with, by construction:
// docsArticleNode() is called by app/docs/[[...slug]]/page.tsx and by the docs
// feed, and the site feed calls the node builders HomepageStructuredData uses.

import {
	faqPageNode,
	HOME_FAQS,
	organizationNode,
	personNode,
	serviceNode,
	softwareApplicationNode,
	techArticleNode,
	websiteNode,
	yonyonOrganizationNode,
	type JsonLdNode,
} from "@/components/structured-data";
import { COUNTS, SITE } from "@/lib/constants";
import { docsHtmlCanonical } from "@/lib/docs-canonical";
import { SKILLS } from "@/lib/generated/skills-data";

/**
 * A skill reference page is /docs/reference/skills/<name> where <name>
 * exists in the generated skills dataset.
 */
export function skillSlugOf(slugs: string[]): string | null {
	if (
		slugs.length === 3 &&
		slugs[0] === "reference" &&
		slugs[1] === "skills" &&
		slugs[2] in SKILLS
	) {
		return slugs[2];
	}
	return null;
}

export type DocsArticleInput = {
	title: string;
	description?: string;
	slugs: string[];
	lastModified?: Date;
};

// The TechArticle node of one docs page. Real schema.org/proficiencyLevel only
// defines "Beginner" | "Expert" (no "Intermediate"), so a skill's "medium"
// complexity is deliberately left unset rather than forced into either bucket:
// see the "never inferred or guessed" rule on techArticleNode's own params.
export function docsArticleNode(page: DocsArticleInput): JsonLdNode {
	const skillSlug = skillSlugOf(page.slugs);
	const skillMeta = skillSlug ? SKILLS[skillSlug] : undefined;
	const proficiencyLevel: "Beginner" | "Expert" | undefined =
		skillMeta?.complexity === "low"
			? "Beginner"
			: skillMeta?.complexity === "high" || skillMeta?.complexity === "max"
				? "Expert"
				: undefined;
	const dependencies =
		skillMeta?.skills && skillMeta.skills.length > 0
			? skillMeta.skills.join(", ")
			: undefined;
	return techArticleNode({
		headline: page.title,
		description: page.description ?? page.title,
		path: `/docs/${page.slugs.join("/")}`,
		...(page.lastModified
			? { dateModified: page.lastModified.toISOString() }
			: {}),
		...(dependencies ? { dependencies } : {}),
		...(proficiencyLevel ? { proficiencyLevel } : {}),
	});
}

// The site's entity nodes as the homepage emits them. The homepage passes the
// live GitHub star count to softwareApplicationNode(); the feed is static, so
// it omits that counter rather than publish a number that goes stale.
export function siteEntityNodes(): JsonLdNode[] {
	return [
		organizationNode(),
		yonyonOrganizationNode(),
		personNode(),
		websiteNode(),
		softwareApplicationNode(),
		serviceNode(),
		faqPageNode(HOME_FAQS),
	];
}

// Standalone docs routes (app/docs/<name>/page.tsx, not MDX) and their
// TechArticle. Each page renders techArticleNode(STANDALONE_DOCS_ARTICLES.x)
// and the docs feed emits the same entries, by construction.
export const STANDALONE_DOCS_ARTICLES = {
	mcp: {
		headline: "OrchestKit MCP server",
		description: "OrchestKit MCP server: hosted Streamable HTTP and Docker stdio.",
		path: "/docs/mcp",
		datePublished: "2026-09-15",
	},
	sdk: {
		headline: "OrchestKit SDK packages",
		description: "OrchestKit SDK packages on npm, PyPI, and Go modules.",
		path: "/docs/sdk",
		datePublished: "2026-09-15",
	},
	commands: {
		headline: "OrchestKit slash commands",
		description: `The ${COUNTS.commands} user-invocable OrchestKit skills.`,
		path: "/docs/commands",
		datePublished: "2026-12-09",
	},
} satisfies Record<string, Parameters<typeof techArticleNode>[0]>;

// A docs page whose canonical URL is another page (the hook spotlight copies
// under reference/hooks/spotlights, the changelog) is the same article, so the
// feed emits only the canonical page.
export function isCanonicalDocsPage(slugs: string[]): boolean {
	return docsHtmlCanonical(slugs) === `${SITE.domain}/docs/${slugs.join("/")}`;
}

// One JSON-LD object per line, each with its own @context (spec 5.1.2).
export function toJsonLines(nodes: JsonLdNode[]): string {
	return nodes
		.map((n) => JSON.stringify({ "@context": "https://schema.org", ...n }))
		.join("\n")
		.concat("\n");
}

export const SCHEMA_FEED_HEADERS = {
	"Content-Type": "application/x-jsonlines; charset=utf-8",
	"Cache-Control": "public, max-age=3600",
};

export type SchemaFeedEntry = {
	path: string;
	contentType: "structuredData/schema.org" | "structuredData/rss";
};

// What /schema-map.xml lists. Every path is a route in this app; enforced by
// __tests__/schema-feeds.test.ts, which calls each one.
export const SCHEMA_FEEDS: readonly SchemaFeedEntry[] = [
	{ path: "/feeds/site.jsonl", contentType: "structuredData/schema.org" },
	{ path: "/feeds/docs.jsonl", contentType: "structuredData/schema.org" },
	{ path: "/rss.xml", contentType: "structuredData/rss" },
];

export const SCHEMA_MAP_URL = `${SITE.domain}/schema-map.xml`;
