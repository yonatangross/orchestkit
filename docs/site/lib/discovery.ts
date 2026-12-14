import { SITE } from "@/lib/constants";

// Both well-known routes share identifiers, URLs and provenance.
// Only ard.json carries the additional search signals.
//
// Every entry below points at a resource this site already serves; the
// catalog is a discovery index over them, not a new surface. Host identity is
// a did:web anchored to the domain and resolvable at /.well-known/did.json. The
// API is unauthenticated and read-only, so the trustManifest advertises a
// verifiable identity and provenance. There is no credential or compliance
// program to attest to.
//
// The manifest hangs off the HOST and off EVERY ENTRY. A consumer reading this
// catalog evaluates a resource, not a publisher: it decides whether to invoke
// the MCP server or load the OpenAPI spec, so the identity and provenance of
// that resource have to travel with the entry it is deciding about. A
// host-level envelope alone leaves every entry unattributed, which is how a
// scanner reading `hasTrustManifest` per entry sees five unsigned rows under a
// signed header. Every entry is served by this same origin and published from
// the same repository, so the same envelope is the truthful answer for each.

// did:web derives from the host: https://orchestkit.dev -> did:web:orchestkit.dev
const HOST_ID = `did:web:${SITE.domain.replace(/^https?:\/\//, "")}`;
// URN authority segment (the bare host) for urn:air:<host>:<type>:<name>.
const URN_HOST = SITE.domain.replace(/^https?:\/\//, "");

// The one trust envelope this publisher can honestly back, shared by the host
// and by every entry.
//
// It carries exactly two claims, both verifiable without asking us:
//   - identity: the did:web resolvable at /.well-known/did.json, whose
//     verification key is the same one in the RFC 9421 key directory.
//   - provenance: the resource is generated from and published from the public
//     source repository, which anyone can read.
//
// Omitted on purpose, because there is nothing to honestly assert: `signature`
// (this origin runs no request-signing bot), `attestations` (no SOC2/HIPAA or
// other compliance program), `trustSchema` (no external governance).
const TRUST_MANIFEST = {
	identity: HOST_ID,
	identityType: "did",
	provenance: [
		{
			relation: "publishedFrom",
			sourceId: "https://github.com/yonatangross/orchestkit",
		},
	],
} as const;

// ARD v0.91 section 4.2 recommends two to five examples per entry.
// https://agenticresourcediscovery.org/spec/
export function discoveryResponse(format: "catalog" | "ard") {
	function discovery(representativeQueries: string[], capabilities?: string[]) {
		return format === "ard" ? { representativeQueries, capabilities } : {};
	}

	const d = SITE.domain;
	const catalog = {
		// This version belongs to the AI Catalog envelope.
		specVersion: "1.0",
		host: {
			displayName: SITE.name,
			identifier: HOST_ID,
			documentationUrl: `${d}/llms.txt`,
			// ARD trustManifest for the catalog host. See TRUST_MANIFEST above for
			// what it claims and what it deliberately leaves out.
			trustManifest: TRUST_MANIFEST,
		},
		entries: [
			{
				identifier: `urn:air:${URN_HOST}:mcp:docs`,
				...discovery([
					"How do I write a skill?",
					"How do I install OrchestKit?",
					"How does graph memory work?",
				], ["orchestkit_docs_search", "orchestkit_docs_get", "orchestkit_skill_get"]),
				displayName: "OrchestKit Docs MCP server",
				type: "application/mcp-server-card+json",
				// The card at <server>/server-card is canonical. The older
				// /.well-known/mcp/server-card.json (with tools[]) stays served.
				url: `${d}/api/mcp/server-card`,
				description:
					"Model Context Protocol server over the OrchestKit documentation. Read-only tools: search the docs and fetch pages as Markdown. Streamable HTTP at /api/mcp, or stdio via the OCI image.",
				trustManifest: TRUST_MANIFEST,
				tags: ["mcp", "documentation", "search", "read-only"],
			},
			{
				identifier: `urn:air:${URN_HOST}:mcp:actions`,
				...discovery([
					"Which skills can I invoke directly?",
					"How can I plan an OrchestKit install without running it?",
					"Can I check a JSON config fragment before using it?",
				], ["orchestkit_list_skills", "orchestkit_install_plan", "orchestkit_doctor_check"]),
				displayName: "OrchestKit Actions MCP server",
				type: "application/mcp-server-card+json",
				// Draft-spec card for the product MCP at /api/mcp/actions. The older
				// /.well-known/mcp/actions-server-card.json (with tools[]) stays served.
				url: `${d}/api/mcp/actions/server-card`,
				description:
					"Read-only product MCP for OrchestKit: list skills, plan an install, check a config fragment. Executes nothing, so every call is safe to make in production. Streamable HTTP at /api/mcp/actions.",
				trustManifest: TRUST_MANIFEST,
				tags: ["mcp", "actions", "read-only"],
			},
			{
				identifier: `urn:air:${URN_HOST}:skills:index`,
				...discovery([
					"Which skill helps me create a conventional commit?",
					"Which skill can fix a GitHub issue?",
					"Which skill can I use to brainstorm ideas?",
				]),
				displayName: "Agent skills index",
				type: "application/json",
				url: `${d}/.well-known/agent-skills/index.json`,
				description:
					"Index of the skills OrchestKit publishes, in the agentskills.io index shape, so an agent can enumerate available capabilities by name.",
				trustManifest: TRUST_MANIFEST,
				tags: ["skills", "discovery", "index"],
			},
			{
				identifier: `urn:air:${URN_HOST}:agent-card:a2a`,
				...discovery([
					"Which transport does the OrchestKit agent prefer?",
					"Does the agent support streaming?",
					"What output formats can the agent return?",
				], ["search-docs", "list-skills", "get-skill"]),
				displayName: "A2A agent card",
				type: format === "ard" ? "application/a2a-agent-card+json" : "application/json",
				url: `${d}/.well-known/agent-card.json`,
				description:
					"Agent-to-Agent (A2A) card describing OrchestKit's agent-facing surface and how to reach it.",
				trustManifest: TRUST_MANIFEST,
				tags: ["a2a", "agent-card", "discovery"],
			},
			{
				identifier: `urn:air:${URN_HOST}:api:openapi`,
				...discovery([
					"Which query parameter does the documentation search endpoint accept?",
					"Can I send a question to /ask with POST?",
					"How do I request a streaming answer from /ask?",
				]),
				displayName: "Documentation search API (OpenAPI 3.1)",
				type: "application/json",
				url: `${d}/openapi.json`,
				description:
					"OpenAPI 3.1 description of the unauthenticated, read-only documentation search + NLWeb query API. Load it to discover the callable surface for function-calling.",
				trustManifest: TRUST_MANIFEST,
				tags: ["openapi", "api", "search", "read-only"],
			},
			{
				identifier: `urn:air:${URN_HOST}:api-catalog:rfc9727`,
				...discovery([
					"Where is the service description for the search API?",
					"Where can I read the search API documentation?",
					"Which URL reports the health of the search service?",
				]),
				displayName: "API catalog (RFC 9727)",
				type: "application/linkset+json",
				url: `${d}/.well-known/api-catalog`,
				description:
					"RFC 9727 linkset enumerating every discoverable API surface with its service-desc, service-doc, and status relations.",
				trustManifest: TRUST_MANIFEST,
				tags: ["api-catalog", "rfc9727", "linkset"],
			},
		],
	};

	return Response.json(catalog, {
		headers: {
			// Long-cache: the catalog only changes when a resource is added.
			"Cache-Control": "public, max-age=3600, s-maxage=86400",
		},
	});
}
