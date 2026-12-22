import { SUNSET_NOTICE_MONTHS } from "@/lib/api-policy";
import { API_VERSION, API_VERSION_HEADER } from "@/lib/api-version";
import { COUNTS, SITE } from "@/lib/constants";
import { OPENAPI_COMPONENTS } from "@/lib/openapi/components";
import { OPENAPI_PATHS } from "@/lib/openapi/paths";

// Single source of truth for the OpenAPI 3.1 description of the public,
// read-only OrchestKit Docs API. Built here (rather than inline in the route)
// so the JSON surface (/api/openapi, /openapi.json) and the YAML twin
// (/api/openapi.yaml) serialize the *same* object — agent-readiness scanners
// (e.g. ora.ai) probe /openapi.json and /api/openapi.yaml by exact path.
export function buildOpenApiSpec() {
	return {
		openapi: "3.1.0",
		info: {
			title: `${SITE.name} Docs API`,
			// The dated API contract version, the same value middleware sends as
			// API-Version: by construction, one constant in lib/api-version.ts.
			version: API_VERSION,
			summary: "Public, read-only API over the OrchestKit documentation.",
			description: `Read-only API for the ${SITE.name} documentation site (${COUNTS.skills} skills, ${COUNTS.agents} agents, ${COUNTS.hooks} hooks in the optional ork-guards). No authentication is required; an optional agent identity can be registered at ${SITE.domain}/agent/identity, see ${SITE.domain}/auth.md. Errors use the RFC 9457 Problem Details shape (served as application/json) and reference the Problem schema. **Versioning:** every API response carries an \`${API_VERSION_HEADER}: ${API_VERSION}\` header naming the dated contract revision being served (also this document's \`info.version\`). On \`/api/*\` (including \`/api/v1/*\`) and \`/ask\`, omit \`${API_VERSION_HEADER}\` or send a valid calendar date (\`YYYY-MM-DD\`) on or before the current revision date. Both serve the latest revision. Malformed or later dates return HTTP 400 with the current date in \`supported_versions\`. Discovery documents, \`/mcp\`, \`/mcp.json\` and \`/agent/identity\` ignore the request header. This is API v1, also reachable under the path-versioned alias \`/api/v1/*\` (e.g. \`/api/v1/search\`). Breaking changes ship under a new \`/api/vN\` prefix; the unversioned path tracks the latest. **Deprecation policy:** nothing is deprecated today. When an endpoint is eventually deprecated, its responses will carry the RFC 9745 \`Deprecation\` header and the RFC 8594 \`Sunset\` header (and a \`Link\` header with \`rel="deprecation"\` pointing at the policy and migration notes), at least ${SUNSET_NOTICE_MONTHS} months before the Sunset date; the endpoint keeps working until the date in \`Sunset\`. Breaking replacements ship under a new \`/api/vN\` prefix so existing integrations stay on their current version. **Rate limits:** 120 requests per minute per IP per endpoint, communicated via the IETF \`RateLimit-*\` response headers (with legacy \`X-RateLimit-*\` twins) on every response including the prerendered discovery surfaces (\`/openapi.json\`, \`/llms.txt\`, \`/.well-known/*\`); exceeding the window returns 429 with \`Retry-After\`. Cache responses and retry transient 5xx with exponential backoff. **Pagination:** list endpoints use opaque cursors, pass \`limit\`, then follow the \`Link: rel="next"\` header (or \`X-Next-Cursor\`) until absent. **Idempotency:** every endpoint except the optional identity registration (\`POST /agent/identity\`, which mints a fresh registration id per call) is a read and therefore idempotent; an \`Idempotency-Key\` request header is accepted and echoed back so clients can correlate retries. **SDKs & packages:** Python, \`pip install orchestkit-hook-contract\` (https://pypi.org/project/orchestkit-hook-contract/); MCP stdio surface, \`docker run -i --rm ghcr.io/yonatangross/orchestkit-docs-mcp\`. The \`Deprecation\`, \`Sunset\` and \`Link\` response headers are declared in \`components/headers\`. Full policy page: ${SITE.domain}/api-policy (Markdown twin: ${SITE.domain}/api-policy.md).`,
			license: {
				name: "MIT",
				url: "https://opensource.org/license/mit",
			},
			contact: { name: SITE.name, url: SITE.github },
		},
		// Machine-readable form of the versioning policy (OpenAPI allows x-
		// extensions on the root object). x-orchestkit-release keeps the plugin
		// release visible now that info.version is the API contract date.
		"x-api-versioning": {
			scheme: "date",
			header: API_VERSION_HEADER,
			current: API_VERSION,
			pathMajor: "/api/v1",
			deprecationHeader: "RFC 9745",
			sunsetHeader: "RFC 8594",
			minimumNoticeMonths: SUNSET_NOTICE_MONTHS,
			policy: `${SITE.domain}/api-policy`,
		},
		"x-orchestkit-release": SITE.version,
		servers: [
			{ url: SITE.domain, description: "Production (latest)" },
		],
		// The versioning/deprecation policy in one machine-readable place a
		// scanner can reach from the spec itself (api-versioning-policy check).
		externalDocs: {
			description: "API versioning, deprecation and sunset policy",
			url: `${SITE.domain}/api-policy`,
		},
		paths: OPENAPI_PATHS,
		components: OPENAPI_COMPONENTS,
	};
}
