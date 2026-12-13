import { createMDX } from "fumadocs-mdx/next";
import { withSourceMapUpload } from "./lib/posthog-sourcemaps.mjs";
import { siteRedirects } from "./lib/site-redirects.mjs";
import { singlePageSkillSlugs } from "./lib/skill-page-slugs.mjs";

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
	// `x-powered-by: Next.js` on every response names the framework to anyone
	// scanning and buys nothing back: no browser, agent or crawler reads it.
	// Measured on production 2026-09-14, every response carried it.
	poweredByHeader: false,
	// Build-time flag passthrough so the client bundle can gate the optional
	// Jev re-ranks without a server round-trip to discover them. Both values are
	// boolean flags, never secrets; TYPESAFE_API_KEY stays server-side.
	// ORK_SITE_JEV_SUGGEST gates the search typeahead, ORK_SITE_JEV_RERANK gates
	// related-pages; they are separate because the typeahead calls per keystroke
	// pause and related-pages calls per page render.
	env: {
		ORK_SITE_JEV_RERANK: process.env.ORK_SITE_JEV_RERANK ?? "",
		ORK_SITE_JEV_SUGGEST: process.env.ORK_SITE_JEV_SUGGEST ?? "",
	},
	images: {
		formats: ["image/avif", "image/webp"],
		remotePatterns: [
			{ protocol: "https", hostname: "cdn.sanity.io", pathname: "/images/**" },
		],
	},
	// Ship the raw .mdx sources so the Markdown-for-Agents route (app/api/md) can
	// read them at runtime on Vercel (they would otherwise be traced only as the
	// compiled MDX components, not as raw files).
	outputFileTracingIncludes: {
		"/api/md/[[...slug]]": ["./content/docs/**/*.mdx"],
		// /llms-full.txt concatenates every doc body at request time.
		"/llms-full.txt": ["./content/docs/**/*.mdx"],
	},
	// Map agent-discovery well-known paths to their route handlers. Done via
	// rewrites (rather than dot-folders under app/) so the URLs are stable and
	// independent of Next's file-router handling of "." segments.
	// PostHog's ingestion API is sensitive to a trailing-slash redirect on its
	// paths, so Next must not add one.
	skipTrailingSlashRedirect: true,
	rewrites: async () => [
		// ── PostHog same-origin proxy (EU cloud) ──────────────────────────────
		// MANDATORY, not an optimisation: the CSP below sets
		// `script-src 'self' 'unsafe-inline'` with no external hosts, so
		// posthog-js loaded from *.posthog.com would be blocked outright.
		// Routing it through our own origin keeps the policy strict AND survives
		// the ad blockers that drop *.posthog.com.
		// Assets and ingestion live on DIFFERENT hosts, and the specific
		// static/array rules must precede the catch-all or it swallows them.
		{
			source: "/ingest/static/:path*",
			destination: "https://eu-assets.i.posthog.com/static/:path*",
		},
		{
			source: "/ingest/array/:path*",
			destination: "https://eu-assets.i.posthog.com/array/:path*",
		},
		{
			source: "/ingest/:path*",
			destination: "https://eu.i.posthog.com/:path*",
		},
		{
			// Agentic Resource Discovery (ARD) catalog — enumerates the agentic
			// resources below (MCP server, skills index, agent card, APIs) so an
			// AI client can find them before invoking.
			source: "/.well-known/ai-catalog.json",
			destination: "/api/well-known/ai-catalog",
		},
		{
			source: "/.well-known/ard.json",
			destination: "/api/well-known/ai-catalog",
		},
		{
			// did:web DID document — resolves the host identity the ARD catalog
			// and its trustManifest claim (did:web:orchestkit.dev).
			source: "/.well-known/did.json",
			destination: "/api/well-known/did",
		},
		{
			source: "/.well-known/agent-skills/index.json",
			destination: "/api/well-known/agent-skills",
		},
		{
			// The skill files the index links to (SKILL.md and its references),
			// prerendered from src/skills by app/agent-skill-files. Two segments
			// minimum, so index.json above never matches.
			source: "/.well-known/agent-skills/:name/:path+",
			destination: "/agent-skill-files/:name/:path+",
		},
		{
			source: "/.well-known/api-catalog",
			destination: "/api/well-known/api-catalog",
		},
		{
			// A2A agent card.
			source: "/.well-known/agent-card.json",
			destination: "/api/well-known/agent-card",
		},
		{
			// MCP server card (both the bare path and the spec-named JSON file).
			source: "/.well-known/mcp",
			destination: "/api/well-known/mcp-server-card",
		},
		{
			source: "/.well-known/mcp/server-card.json",
			destination: "/api/well-known/mcp-server-card",
		},
		{
			// Alternate well-known filenames agents probe for the server card.
			source: "/.well-known/mcp.json",
			destination: "/api/well-known/mcp-server-card",
		},
		{
			source: "/.well-known/mcp/manifest.json",
			destination: "/api/well-known/mcp-server-card",
		},
		// Actions MCP server card - read-only CLI tools
		{
			source: "/.well-known/mcp/actions-server-card.json",
			destination: "/api/well-known/mcp-actions-server-card",
		},
		{
			source: "/.well-known/mcp/actions",
			destination: "/api/well-known/mcp-actions-server-card",
		},
		{
			source: "/mcp.json",
			destination: "/api/well-known/mcp-server-card",
		},
		{
			// RFC 9728 Protected Resource Metadata. Identity is optional: this
			// names the authorization server below and the bearer method.
			source: "/.well-known/oauth-protected-resource",
			destination: "/api/well-known/oauth-protected-resource",
		},
		{
			// RFC 8414 Authorization Server Metadata: this origin issues the
			// anonymous identity assertion at /agent/identity (agent_auth block).
			source: "/.well-known/oauth-authorization-server",
			destination: "/api/well-known/oauth-authorization-server",
		},
		{
			// Web Bot Auth key directory (RFC 9421 HTTP Message Signatures) —
			// publishes an Ed25519 verification key so signed agents are
			// distinguishable from spoofers.
			source: "/.well-known/http-message-signatures-directory",
			destination: "/api/well-known/http-message-signatures-directory",
		},
		{
			// NLWeb natural-language query endpoint.
			source: "/ask",
			destination: "/api/ask",
		},
		{
			// WebMCP: expose the MCP server at the bare /mcp path so it's
			// browser-discoverable (the /.well-known/mcp server-card is separate).
			source: "/mcp",
			destination: "/api/mcp",
		},
		{
			// Path-versioned API alias: /api/v1/* → /api/* (this is API v1).
			source: "/api/v1/:path*",
			destination: "/api/:path*",
		},
		{
			// OpenAPI spec at the canonical agent-probed path. The spec is served
			// by app/api/openapi; agents + scanners (ora.ai) look for /openapi.json.
			source: "/openapi.json",
			destination: "/api/openapi",
		},
		{
			// Same spec under the conventional /api/openapi.json filename.
			source: "/api/openapi.json",
			destination: "/api/openapi",
		},
		{
			// YAML twin at the .yaml path OpenAPI tooling probes by exact name.
			source: "/api/openapi.yaml",
			destination: "/api/openapi-yaml",
		},
	],
	redirects: async () => siteRedirects(singlePageSkillSlugs()),
	headers: async () => [
		{
			source: "/(.*)",
			headers: [
				// Public, read-only site + agent API: allow any origin so
				// cross-origin (incl. browser-based) AI agents can actually read
				// /ask, /api/mcp, the well-known cards, and the markdown/llms feeds.
				// Locking this to the apex blocked every cross-origin agent.
				{ key: "Access-Control-Allow-Origin", value: "*" },
				{
					key: "Access-Control-Allow-Methods",
					value: "GET, POST, OPTIONS",
				},
				{
					// A browser-based MCP host on another origin sends MCP transport
					// headers on every POST to /api/mcp, so each one must be allowed
					// here or the preflight fails before the request is made. Names
					// from the MCP spec, Streamable HTTP transport, read at revision
					// 2026-07-28: MCP-Protocol-Version, Mcp-Method and Mcp-Name are
					// required request headers in that revision; Mcp-Session-Id and
					// Last-Event-ID are the 2025-06-18 to 2025-11-25 headers, which
					// clients of the version this server speaks (2025-06-18) still send.
					key: "Access-Control-Allow-Headers",
					value: [
						"Content-Type",
						"Accept",
						"API-Version",
						"MCP-Protocol-Version",
						"Mcp-Method",
						"Mcp-Name",
						"Mcp-Session-Id",
						"Last-Event-ID",
					].join(", "),
				},
				{
					// Without this, the CORS allowance above is only half a grant. A
					// cross-origin reader can see the BODY but only the six CORS-safelisted
					// response headers, so a browser-based agent fetching /api/search gets
					// `null` from every RateLimit-* lookup and cannot pace itself, while
					// curl sees them fine. Same request, different visibility, no error
					// either way. Everything listed here is a public pacing or policy
					// signal already sent to every client, plus Mcp-Session-Id, which an
					// MCP client on the 2025-06-18 to 2025-11-25 transport must read back.
					key: "Access-Control-Expose-Headers",
					value: [
						"API-Version",
						"RateLimit-Policy",
						"RateLimit-Limit",
						"RateLimit-Remaining",
						"RateLimit-Reset",
						"X-RateLimit-Limit",
						"X-RateLimit-Remaining",
						"X-RateLimit-Reset",
						"Retry-After",
						"Link",
						"Deprecation",
						"Sunset",
						"X-Total-Count",
						"X-Next-Cursor",
						"Mcp-Session-Id",
					].join(", "),
				},
				// RFC 8288 Link headers — advertise agent-discovery resources so agents
				// can find the API catalog and machine-readable docs from any response.
				{
					key: "Link",
					value: [
						'</.well-known/api-catalog>; rel="api-catalog"',
						'</llms.txt>; rel="service-doc"',
						'</.well-known/agent-skills/index.json>; rel="https://agentskills.io/rel/index"',
						'</.well-known/agent-card.json>; rel="https://a2a.dev/rel/agent-card"',
						'</.well-known/mcp/server-card.json>; rel="https://modelcontextprotocol.io/rel/server-card"',
						'</api-policy.md>; rel="deprecation"',
					].join(", "),
				},
				// Vary on Accept AND User-Agent: the same URL serves HTML or Markdown
				// depending on BOTH (see middleware.ts, which rewrites on
				// `Accept: text/markdown` and, since the bot-UA branch, on a known AI
				// crawler's User-Agent). A shared cache that keys only on Accept would
				// store GPTBot's Markdown under the browser's cache key and serve raw
				// Markdown to readers, so the User-Agent token is load-bearing.
				{ key: "Vary", value: "Accept, Accept-Encoding, User-Agent" },
				{ key: "X-Frame-Options", value: "DENY" },
				{ key: "X-Content-Type-Options", value: "nosniff" },
				// The base policy. A response header cannot depend on consent, and a stricter one would also
				// cut document.referrer after a same-origin navigation for visitors who allowed analytics.
				// Anonymous beacons set their own request policy instead (lib/search-beacon.ts).
				{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
				{
					key: "Permissions-Policy",
					value: "camera=(), microphone=(), geolocation=()",
				},
				{
					key: "Strict-Transport-Security",
					value: "max-age=63072000; includeSubDomains; preload",
				},
				{
					key: "Content-Security-Policy",
					value: [
						"default-src 'self'",
						// 'unsafe-eval' only in dev — Turbopack/React dev mode needs eval();
						// production stays strict (no eval, React never uses it in prod).
						// va.vercel-scripts.com is the DEV-ONLY origin for Vercel Analytics
						// and Speed Insights (script.debug.js). In production both inject
						// same-origin under /_vercel/, already covered by 'self', so this
						// allowance is deliberately kept out of the production policy.
						`script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval' https://va.vercel-scripts.com" : ""}`,
						// worker-src exists ONLY for PostHog session replay, which runs on
						// /docs/reference/* (see instrumentation-client.ts). The replay
						// recorder starts a Web Worker from a blob: URL; with no worker-src
						// the browser falls back to script-src, which has no blob:, and the
						// worker is refused. This grants blob: to workers alone. script-src
						// is untouched, so no blob: or third-party page script can run.
						"worker-src 'self' blob:",
						"style-src 'self' 'unsafe-inline'",
						"img-src 'self' data: https:",
						"font-src 'self' data:",
						`connect-src 'self' https:${process.env.NODE_ENV === "development" ? " http://localhost:4747" : ""}`,
						"media-src 'self' https://cdn.sanity.io",
						"frame-ancestors 'none'",
					].join("; "),
				},
			],
		},
		{
			// Skill files the agent-skills index links to (app/agent-skill-files).
			// They are data for agents, not pages: a skill's HTML template must
			// never run on this origin, so every file is served sandboxed with no
			// allowed sources, besides being typed text/plain. Two segments
			// minimum, so index.json keeps the global headers.
			source: "/.well-known/agent-skills/:name/:path+",
			headers: [
				{ key: "X-Robots-Tag", value: "noindex" },
				{ key: "Content-Security-Policy", value: "sandbox; default-src 'none'" },
			],
		},
		{
			// Lab playgrounds (public/lab/*.html): self-contained working artifacts.
			// - noindex: the gallery page is the indexed front door, not the raw files.
			// - frame-ancestors/X-Frame-Options relaxed to same-origin so the docs
			//   pages can embed them in sandboxed iframes (global default is DENY).
			source: "/lab/:path*",
			headers: [
				{ key: "X-Robots-Tag", value: "noindex" },
				{ key: "X-Frame-Options", value: "SAMEORIGIN" },
				{
					key: "Content-Security-Policy",
					value: [
						"default-src 'self'",
						"script-src 'self' 'unsafe-inline'",
						"style-src 'self' 'unsafe-inline'",
						"img-src 'self' data:",
						"font-src 'self' data:",
						"frame-ancestors 'self'",
					].join("; "),
				},
			],
		},
	],
};

const site = withMDX(config);

// Uploads source maps to PostHog at build time, then deletes them so the site
// keeps serving none. Loaded only when a personal API key is set, so preview,
// local and CI builds skip the wrapper and its CLI entirely. It stays the
// outermost wrapper: PostHog's build hooks are dropped otherwise.
export default await withSourceMapUpload(site, process.env);
