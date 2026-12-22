// JSON-LD structured data for AI-search entity recognition.
//
// `sameAs` on the Organization node is the single highest-leverage property for
// disambiguating the OrchestKit entity (the brand collides with an unrelated
// music artist in training corpora). One canonical Organization block is reused
// everywhere via @id linking so the entity graph never sees conflicting
// identifiers. Ratings are NEVER fabricated — GitHub stars are surfaced as an
// honest InteractionCounter, not a fake aggregateRating.

import { COUNTS, INTEGRATIONS, ORG, PERSON, SAME_AS, SITE, YONYON } from "@/lib/constants";

const ORG_ID = `${SITE.domain}/#organization`;
const WEBSITE_ID = `${SITE.domain}/#website`;
const SOFTWARE_ID = `${SITE.domain}/#software`;
const PERSON_ID = `${PERSON.url}#person`;
// The Yonyon studio Organization reuses the apex brand site's entity IRI
// (declared by yonyon.ai itself) instead of minting a docs-subdomain one:
// referencing the same @id is what makes this a restatement of one entity
// rather than a second Organization that competes with the apex (#4144).
const YONYON_ORG_ID = `${YONYON.apex}/#organization`;

// Cross-harness, from lib/host-support.ts: the full plugin with hooks is Claude
// Code; Cursor, Codex and five more hosts load the parts their formats support.
const SUMMARY = `OrchestKit is a free, open-source library of skills and agents for AI coding agents: Claude Code, Cursor, Codex and five more hosts. On Claude Code it is one plugin with ${COUNTS.skills} skills and ${COUNTS.agents} agents with built-in security patterns, and ${COUNTS.hooks} lifecycle hooks in the optional ork-guards plugin.`;

export type JsonLdNode = Record<string, unknown>;

function JsonLd({ data }: { data: JsonLdNode }) {
	return (
		<script
			type="application/ld+json"
			// biome-ignore lint/security/noDangerouslySetInnerHtml: JSON.stringify output of a static, server-built object — no user input.
			dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
		/>
	);
}

export function organizationNode(): JsonLdNode {
	return {
		"@type": "Organization",
		"@id": ORG_ID,
		name: SITE.name,
		// Brand disambiguation: the apex brand "Yonyon" collides with an unrelated
		// music artist in search/training corpora; alternateName ties the studio
		// name to THIS entity so name-based queries resolve here.
		alternateName: ["Yonyon", "OrchestKit by Yonyon"],
		url: SITE.domain,
		logo: `${SITE.domain}/favicon.svg`,
		description: SUMMARY,
		sameAs: [...SAME_AS],
		// Machine-resolvable cross-registry IDs — a strong Identity signal that
		// reconciles this entity against authoritative knowledge graphs.
		identifier: [
			{ "@type": "PropertyValue", propertyID: "Wikidata", value: "Q140128295" },
			{
				"@type": "PropertyValue",
				propertyID: "MCP Registry",
				value: "io.github.yonatangross/orchestkit",
			},
		],
		// Studio relationship: OrchestKit is published by the Yonyon studio. The
		// reciprocal subOrganization edge lives on the Yonyon node.
		parentOrganization: { "@id": YONYON_ORG_ID },
		founder: { "@id": PERSON_ID },
		contactPoint: {
			"@type": "ContactPoint",
			contactType: "technical support",
			url: ORG.supportUrl,
		},
		// Country-level address — the maintainer's country (honest; no registered
		// business street address for a solo open-source project).
		address: {
			"@type": "PostalAddress",
			addressCountry: ORG.country,
		},
	};
}

// Yonyon — the publisher studio as a first-class Organization. OrchestKit is its
// subOrganization (the reciprocal parentOrganization edge lives on the org node).
// disambiguatingDescription separates the studio from the unrelated musician so a
// "yonyon"-keyed query resolves to this product rather than the name collision.
//
// Entity alignment (#4144): the official website (url) is the apex studio
// domain, and the apex brand page + the docs-subdomain /yonyon twin are listed
// as sameAs, so this node merges with the Organization the apex brand page
// declares (same @id) instead of declaring a second studio entity. The docs
// subdomain appears only as this page's own url (mainEntityOfPage), never as
// the official website.
export function yonyonOrganizationNode(): JsonLdNode {
	return {
		"@type": "Organization",
		"@id": YONYON_ORG_ID,
		name: YONYON.name,
		description: YONYON.description,
		disambiguatingDescription: YONYON.disambiguation,
		url: YONYON.apex,
		logo: { "@type": "ImageObject", ...YONYON.logo },
		mainEntityOfPage: YONYON.url,
		sameAs: [YONYON.apex, YONYON.apexPage, YONYON.wikidata],
		identifier: [
			{ "@type": "PropertyValue", propertyID: "Wikidata", value: "Q141457913" },
		],
		founder: { "@id": PERSON_ID },
		subOrganization: { "@id": ORG_ID },
		address: {
			"@type": "PostalAddress",
			addressCountry: ORG.country,
		},
	};
}

// Service node — broadens schema-type coverage and describes the free offering.
export function serviceNode(): JsonLdNode {
	return {
		"@type": "Service",
		name: SITE.name,
		serviceType: "AI-assisted software development toolkit",
		description: SUMMARY,
		provider: { "@id": ORG_ID },
		areaServed: "Worldwide",
		offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
	};
}

export function personNode(): JsonLdNode {
	return {
		"@type": "Person",
		"@id": PERSON_ID,
		name: PERSON.name,
		url: PERSON.url,
		sameAs: [PERSON.url],
	};
}

export function websiteNode(): JsonLdNode {
	return {
		"@type": "WebSite",
		"@id": WEBSITE_ID,
		name: SITE.name,
		url: SITE.domain,
		publisher: { "@id": ORG_ID },
		potentialAction: {
			"@type": "SearchAction",
			target: {
				"@type": "EntryPoint",
				urlTemplate: `${SITE.domain}/docs?q={search_term_string}`,
			},
			"query-input": "required name=search_term_string",
		},
	};
}

// Integration partners as Organization stubs, for the `mentions` property.
// `mentions` (unlike `sameAs`) correctly models "referenced, not identical" —
// each provider in lib/constants.ts#INTEGRATIONS is a real, verifiable
// dependency or documented integration, never an aspirational partnership.
function integrationMentionNodes(): JsonLdNode[] {
	return INTEGRATIONS.map((integration) => ({
		"@type": "Organization",
		name: integration.name,
		url: integration.url,
		description: integration.description,
	}));
}

// SoftwareApplication — a free dev tool. `offers.price` is "0" (honest), and
// GitHub stars (when known) surface as an InteractionCounter rather than a
// fabricated aggregateRating.
export function softwareApplicationNode(starCount?: number | null): JsonLdNode {
	const node: JsonLdNode = {
		"@type": "SoftwareApplication",
		"@id": SOFTWARE_ID,
		name: SITE.name,
		applicationCategory: "DeveloperApplication",
		applicationSubCategory: "AI development toolkit",
		operatingSystem: "macOS, Linux, Windows",
		softwareVersion: SITE.version,
		description: SUMMARY,
		url: SITE.domain,
		sameAs: [SITE.github],
		downloadUrl: SITE.github,
		license: "https://opensource.org/license/mit",
		publisher: { "@id": ORG_ID },
		offers: {
			"@type": "Offer",
			price: "0",
			priceCurrency: "USD",
		},
		softwareRequirements: `Claude Code ${SITE.ccVersion}`,
		mentions: integrationMentionNodes(),
	};
	if (typeof starCount === "number" && starCount > 0) {
		node.interactionStatistic = {
			"@type": "InteractionCounter",
			interactionType: "https://schema.org/LikeAction",
			userInteractionCount: starCount,
		};
	}
	return node;
}

// TechArticle for a content/marketing page — wires the page into the entity
// graph by @id (author → Person, publisher → Organization, about → the
// SoftwareApplication) so orank's agent reviewer sees authored, attributed
// developer resources rather than orphan HTML.
export function techArticleNode(args: {
	headline: string;
	description: string;
	path: string;
	datePublished?: string;
	dateModified?: string;
	// Real schema.org/TechArticle properties (verified: schema.org/dependencies,
	// schema.org/proficiencyLevel — the latter's only defined values are
	// "Beginner" and "Expert"). Pass these only when the caller has a genuine
	// source for them (e.g. a skill's declared `skills` dependency list and
	// `complexity` field) — never inferred or guessed.
	dependencies?: string;
	proficiencyLevel?: "Beginner" | "Expert";
}): JsonLdNode {
	const url = `${SITE.domain}${args.path}`;
	const node: JsonLdNode = {
		"@type": "TechArticle",
		"@id": `${url}#article`,
		headline: args.headline,
		description: args.description,
		url,
		mainEntityOfPage: url,
		inLanguage: "en",
		author: { "@id": PERSON_ID },
		publisher: { "@id": ORG_ID },
		about: { "@id": SOFTWARE_ID },
		isPartOf: { "@id": WEBSITE_ID },
	};
	if (args.datePublished) node.datePublished = args.datePublished;
	if (args.dateModified) node.dateModified = args.dateModified;
	if (args.dependencies) node.dependencies = args.dependencies;
	if (args.proficiencyLevel) node.proficiencyLevel = args.proficiencyLevel;
	return node;
}

export type Faq = { question: string; answer: string };

export function faqPageNode(faqs: readonly Faq[]): JsonLdNode {
	return {
		"@type": "FAQPage",
		mainEntity: faqs.map((f) => ({
			"@type": "Question",
			name: f.question,
			acceptedAnswer: { "@type": "Answer", text: f.answer },
		})),
	};
}

export function breadcrumbNode(
	items: Array<{ name: string; url: string }>,
): JsonLdNode {
	return {
		"@type": "BreadcrumbList",
		itemListElement: items.map((item, i) => ({
			"@type": "ListItem",
			position: i + 1,
			name: item.name,
			item: item.url,
		})),
	};
}

// Homepage WebPage node carrying speakable markup. The selectors target the hero
// headline and value proposition so voice assistants read the right content.
function homeWebPageNode(): JsonLdNode {
	return {
		"@type": "WebPage",
		"@id": `${SITE.domain}/#webpage`,
		url: SITE.domain,
		name: `${SITE.name}: AI Development Toolkit`,
		isPartOf: { "@id": WEBSITE_ID },
		about: { "@id": ORG_ID },
		primaryImageOfPage: `${SITE.domain}/opengraph-image`,
		speakable: {
			"@type": "SpeakableSpecification",
			cssSelector: ["[data-speakable-headline]", "[data-speakable-summary]"],
		},
	};
}

// The default homepage FAQ — accurate, fact-dense answers (chunk-friendly for
// LLM retrieval). Plain text, no Markdown: components/home-faq.tsx renders the
// same strings in the page, and the visible text must match the JSON-LD.
// That holds by construction: both read HOME_FAQS.
export const HOME_FAQS: Faq[] = [
	{
		question: "What is OrchestKit?",
		answer: SUMMARY,
	},
	{
		question: "Is OrchestKit free?",
		answer:
			"Yes. OrchestKit is open source under the MIT license. There are no paid tiers, no usage limits, and no account is required.",
	},
	{
		question: "How do I install OrchestKit?",
		answer: `Inside Claude Code ${SITE.ccVersion}, run ${SITE.installSlashCommands[0]}. From a terminal, run ${SITE.installCommand}. The plugin installs all skills and agents together. The hooks are in the optional ork-guards plugin.`,
	},
	{
		question: "What is Claude Code?",
		answer:
			"Claude Code is Anthropic's agentic command-line coding tool. OrchestKit is a plugin that extends it with curated skills, specialized agents, and optional lifecycle hooks.",
	},
	{
		question: "Who builds OrchestKit, and what is Yonyon?",
		answer:
			"OrchestKit is built and published by Yonyon, an independent software studio founded by Yonatan Gross. Yonyon is the studio behind the product (the docs live at orchestkit.dev) and is not affiliated with the musician of the same name.",
	},
	{
		question: "How does OrchestKit compare to GitHub Copilot or Cursor?",
		answer:
			"Cursor is one of the hosts OrchestKit installs into: Cursor loads the same ork plugin as Claude Code, without the Claude hook scripts. GitHub Copilot is not one of its hosts today. OrchestKit is not an editor or an autocomplete; it is a library of skills, agents and optional quality-gate hooks that runs inside the agent you already use.",
	},
];

// Single homepage graph: Organization + Person + WebSite + WebPage(speakable) +
// SoftwareApplication + FAQPage, linked by @id.
export function HomepageStructuredData({
	starCount,
}: {
	starCount?: number | null;
}) {
	const graph = {
		"@context": "https://schema.org",
		"@graph": [
			organizationNode(),
			yonyonOrganizationNode(),
			personNode(),
			websiteNode(),
			homeWebPageNode(),
			softwareApplicationNode(starCount),
			serviceNode(),
			faqPageNode(HOME_FAQS),
			// Root BreadcrumbList — broadens the homepage schema graph and gives
			// search/agent crawlers the canonical site root in the same crumb shape
			// every interior page emits, so the trail is consistent sitewide.
			breadcrumbNode([{ name: "Home", url: SITE.domain }]),
		],
	};
	return <JsonLd data={graph} />;
}

// Reusable wrapper for non-home pages that want an Organization + a page-specific
// node (e.g. a trust page emitting Organization + BreadcrumbList).
export function StructuredData({ nodes }: { nodes: JsonLdNode[] }) {
	return (
		<JsonLd
			data={{ "@context": "https://schema.org", "@graph": nodes }}
		/>
	);
}
