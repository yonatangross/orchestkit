import { API_ACCESS } from "@/lib/api-contract-copy";
import { COUNTS, SITE, YONYON } from "@/lib/constants";
import { developerResourceLines } from "@/lib/developer-resources";
import { HOOKS_LIMIT, HOST_SUPPORT, hostSummary } from "@/lib/host-support";
import { SECTION_ORDER, orderedPages } from "@/lib/docs-content";

// /llms.txt — lean navigation index (kept well under the 30,000-char
// recommendation). One link per top-level section plus the machine-readable
// resource map. The exhaustive page list lives in /docs/llms.txt and the
// budgeted content in /llms-full.txt.
export const revalidate = false;

const SECTION: Record<string, { title: string; blurb: string }> = {
	"getting-started": {
		title: "Getting Started",
		blurb: "Install OrchestKit and ship your first feature.",
	},
	foundations: {
		title: "Concepts",
		blurb: "How skills, agents, and hooks fit together.",
	},
	memory: { title: "Memory", blurb: "The 3-tier persistent knowledge graph." },
	analytics: { title: "Analytics", blurb: "Usage, cost, and session insights." },
	guides: { title: "Guides", blurb: "Task-focused how-tos." },
	cookbook: {
		title: "Cookbook",
		blurb: "End-to-end recipes for common workflows.",
	},
	skills: { title: "Skills", blurb: `Reference for all ${COUNTS.skills} skills.` },
	agents: { title: "Agents", blurb: `Reference for all ${COUNTS.agents} agents.` },
	hooks: {
		title: "Hooks",
		blurb: `Reference for all ${COUNTS.hooks} lifecycle hooks.`,
	},
	reference: { title: "Reference", blurb: "Generated component reference." },
	troubleshooting: {
		title: "Troubleshooting",
		blurb: "Fixes for common issues.",
	},
	showcase: { title: "Showcase", blurb: "What teams build with OrchestKit." },
	changelog: { title: "Changelog", blurb: "Release history." },
};

export function GET() {
	// Pick the landing page (shortest slug) for each top-level section.
	const landing = new Map<string, { url: string; depth: number }>();
	for (const page of orderedPages()) {
		const section = page.slugs[0] ?? "other";
		const current = landing.get(section);
		if (!current || page.slugs.length < current.depth) {
			landing.set(section, { url: page.url, depth: page.slugs.length });
		}
	}

	const sectionLines = SECTION_ORDER.filter((s) => landing.has(s)).map((s) => {
		const meta = SECTION[s];
		return `- [${meta?.title ?? s}](${landing.get(s)?.url}): ${meta?.blurb ?? ""}`;
	});

	const lines = [
		`# ${SITE.name}`,
		"",
		`> Free, open-source skill and agent library for ${hostSummary()}: ${COUNTS.skills} skills, ${COUNTS.agents} agents, ${COUNTS.hooks} hooks.`,
		"",
		"## What it is",
		"",
		`${SITE.name} is a library for AI coding agents. On Claude Code it is one plugin with ${COUNTS.skills} reusable skills, ${COUNTS.agents} specialist agents, and ${COUNTS.hooks} lifecycle hooks, encoding auth/migration/API/testing patterns, security gates, and quality checks so the agent works to your standards out of the box. Cursor, Codex, Devin, OpenCode, Muse Code, Pi and Antigravity load the parts their formats support (see Where it runs). It is not a hosted service and not an editor assistant.`,
		`Publisher: ${SITE.name} is built by Yonyon, an independent software studio (${YONYON.apex}, brand page ${YONYON.apexPage}). The studio name "Yonyon" is unrelated to the musician of the same name; the product and docs live at ${SITE.domain}; see ${SITE.domain}/yonyon.`,
		"",
		"## Where it runs",
		"",
		...HOST_SUPPORT.map((h) => `- ${h.name}: ${h.gets}. Install: \`${h.install}\``),
		`- ${HOOKS_LIMIT}`,
		"",
		"## Use cases",
		"",
		"- Implement a feature end-to-end with parallel specialist agents (`/ork:implement`).",
		"- Review a PR with parallel reviewers synthesized into one comment (`/ork:review-pr`).",
		"- Generate conventional commits, fix GitHub issues, run security audits, set up persistent memory.",
		"- Enforce security + quality automatically via lifecycle hooks on Claude Code (no manual invocation).",
		"",
		"## Constraints",
		"",
		`- Runs locally inside the agent host; on Claude Code it needs version ${SITE.ccVersion}.`,
		"- Free (MIT), no paid tiers, no account. The public docs/search API is read-only and unauthenticated.",
		"- Not a standalone editor or a hosted service; it extends the agent you already run. A separate scripting CLI is listed below.",
		"",
		"## For AI agents",
		"",
		`- To find matching documentation: NLWeb \`/ask\` endpoint at ${SITE.domain}/ask (GET ?query= or POST JSON, list results only, omit query for usage; SSE streaming via ?streaming=true), or \`GET /api/search?query=...\`.`,
		"- To read a docs page as Markdown: append `.md` to its URL, or send `Accept: text/markdown`.",
		`- To use tools natively: connect to the MCP server (Streamable HTTP) at ${SITE.domain}/api/mcp (read-only tools), or run it locally over stdio: \`docker run -i --rm ghcr.io/yonatangross/orchestkit-docs-mcp\`. Server card: ${SITE.domain}/.well-known/mcp/server-card.json. Registry entry: \`io.github.yonatangross/orchestkit\` on registry.modelcontextprotocol.io.`,
		`- To plan against the product with zero side effects: the OrchestKit Actions MCP (Streamable HTTP) at ${SITE.domain}/api/mcp/actions exposes three read-only tools (list skills, install plan, doctor check) and executes nothing. Server card: ${SITE.domain}/.well-known/mcp/actions-server-card.json.`,
		`- There is no sandbox or test environment. The hosted tools are read-only, so a call against production changes nothing. How to try ${SITE.name} safely, including a scratch local project: ${SITE.domain}/docs/getting-started/sandbox (Markdown: append \`.md\`).`,
		`- ${API_ACCESS} On transient \`5xx\`, retry with exponential backoff.`,
		"- Every API response carries IETF `RateLimit-*` headers (120 req/min per IP per endpoint); a `429` also carries `Retry-After`. Pace yourself from the headers rather than probing for the ceiling.",
		"- An unknown path returns a real `404` (never a `200` shell) whose body lists where to look next, Markdown with `Accept: text/markdown`, RFC 9457 JSON otherwise.",
		"",
		// orank "Developer resource discoverability": an agent that knows the
		// product name must find a recognizable resource type (API docs, OpenAPI
		// spec, MCP server, auth docs, developer portal, SDK docs). Each line
		// names the product AND the type, from lib/developer-resources.ts.
		"## Developer resources",
		"",
		...developerResourceLines(),
		"",
		"## Documentation",
		"",
		...sectionLines,
		"",
		"## Machine-readable resources",
		"",
		"- [Budgeted documentation dump](/llms-full.txt)",
		"- [Full page index](/docs/llms.txt)",
		// Every developer-surface line below names the product. An agent that
		// searches this file for "OrchestKit API" / "OrchestKit MCP" has to hit
		// the line itself, not infer the product from the heading.
		`- [${SITE.name} API surface context](/api/llms.txt)`,
		`- [${SITE.name} API reference: OpenAPI 3.1 spec, load it to discover the API surface for function-calling](/openapi.json) · [YAML](/api/openapi.yaml)`,
		`- [${SITE.name} NLWeb /ask endpoint: POST a natural-language query; supports SSE streaming](/ask)`,
		"- [Agent skills on skills.sh (official, self-published)](https://www.skills.sh/yonatangross/orchestkit)",
		`- [${SITE.name} developer resource hub: API docs, OpenAPI spec, MCP server, SDK packages](/developers) · [as Markdown](/developers.md) · [scoped index](/developers/llms.txt)`,
		`- [${SITE.name} llms.txt navigation index](/llms.txt)`,
		`- [${SITE.name} llms-full.txt budgeted docs dump](/llms-full.txt)`,
		`- [About ${SITE.name}](/about) · [as Markdown](/about.md)`,
		"- [About Yonyon, the studio behind OrchestKit](/yonyon) · [as Markdown](/yonyon.md)",
		"- [Best Claude Code plugins roundup (maintainer-disclosed)](/best-claude-code-plugins)",
		"- [Claude Agent SDK vs Claude Code plugins](/claude-agent-sdk-vs-claude-code-plugins)",
		`- [Add the ${SITE.name} plugin marketplace to Claude Code: commands, what it lists, how it is pinned](/claude-code-plugins-marketplace)`,
		`- [${SITE.name} Docs MCP server (Streamable HTTP)](/api/mcp) · [${SITE.name} MCP server card](/.well-known/mcp/server-card.json) · [${SITE.name} Docs MCP server card (draft spec)](/api/mcp/server-card) · [MCP well-known](/.well-known/mcp)`,
		`- [${SITE.name} Actions MCP server, read-only product tools (Streamable HTTP)](/api/mcp/actions) · [${SITE.name} Actions MCP server card](/.well-known/mcp/actions-server-card.json) · [${SITE.name} Actions MCP server card (draft spec)](/api/mcp/actions/server-card)`,
		`- [${SITE.name} API catalog (RFC 9727)](/.well-known/api-catalog)`,
		"- [Changelog](/changelog) · [RSS](/rss.xml)",
		"- [Pricing](/pricing.md)",
		`- [${SITE.name} API versioning, deprecation & sunset policy](/api-policy) · [as Markdown](/api-policy.md)`,
		// registry.npmjs.org, not www.npmjs.com: the www host is behind a
		// Cloudflare bot challenge and answers any non-browser client with a 403
		// "Just a moment..." interstitial (measured 2026-08-23 with a ClaudeBot
		// UA: 403 on both www URLs, 200 on both registry URLs). Every reader of
		// this file is by definition a non-browser client, so the link it was
		// given could never be followed. The registry is also the better answer
		// for an agent: it returns the package document as JSON (versions, dist
		// tags, bin entries) instead of a rendered marketing page. Same package,
		// same name, reachable URL.
		"- [CLI: `npx orchestkit` on npm](https://registry.npmjs.org/orchestkit) - install, search, ask, read, mcp, doctor. Zero deps, Node >= 20. Also aliased as `ork`.",
		"- [Python package: orchestkit on PyPI](https://pypi.org/project/orchestkit/)",
		"- [Python schemas: orchestkit-hook-contract on PyPI](https://pypi.org/project/orchestkit-hook-contract/)",
		// pkg.go.dev/github.com/yonatangross/orchestkit/sdk returns 404 (module
		// path is real in-repo; proxy has no versions yet). Link the GitHub tree
		// that answers 200 instead of a dead docs page.
		"- [Go module source: github.com/yonatangross/orchestkit/sdk](https://github.com/yonatangross/orchestkit/tree/main/sdk)",
		"- [Docs MCP server image (stdio): ghcr.io/yonatangross/orchestkit-docs-mcp](https://github.com/yonatangross/orchestkit/pkgs/container/orchestkit-docs-mcp)",
		"",
	];

	return new Response(lines.join("\n"), {
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
		},
	});
}
