// Single source for the public API version signal.
//
// The version is a date: the day the current API contract took effect. It is
// sent as the `API-Version` response header on every API response (stamped in
// middleware.ts, the one place that sees every request, errors and the MCP
// endpoint included), published as OpenAPI info.version, and stated on the
// /api-policy page. Bump it only together with a contract change; read the
// policy in lib/api-policy.ts for what counts as breaking.
//
// The /api/v1/* path alias stays as it was: the path prefix names the major
// contract, the dated header names the revision of it being served.

export const API_VERSION = "2026-12-05";

export const API_VERSION_HEADER = "API-Version";

/** A client can request any calendar date through the current revision. */
export function isSupportedApiVersion(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value > API_VERSION) return false;
	// Round-trip in UTC because Date normalizes impossible dates like February 30.
	const date = new Date(value);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Public paths outside /api that next.config.mjs rewrites INTO /api. A request
 * arrives at middleware under its public path, so these need naming here.
 * __tests__/api-version.test.ts reads the real rewrite table and fails when a
 * new /api rewrite is missing from this list.
 */
export const API_ALIAS_PATHS: ReadonlySet<string> = new Set([
	"/.well-known/ai-catalog.json",
	"/.well-known/ard.json",
	"/.well-known/did.json",
	"/.well-known/agent-skills/index.json",
	"/.well-known/api-catalog",
	"/.well-known/agent-card.json",
	"/.well-known/mcp",
	"/.well-known/mcp/server-card.json",
	"/.well-known/mcp.json",
	"/.well-known/mcp/manifest.json",
	"/.well-known/mcp/actions-server-card.json",
	"/.well-known/mcp/actions",
	"/mcp.json",
	"/.well-known/oauth-protected-resource",
	"/.well-known/oauth-authorization-server",
	"/.well-known/http-message-signatures-directory",
	"/ask",
	"/mcp",
	"/openapi.json",
]);

// Served outside /api with no rewrite, and published in the OpenAPI paths.
// __tests__/api-version-header.test.ts asserts the header on every published
// path, so a new one outside /api fails there until it is named.
const API_DIRECT_PATHS: ReadonlySet<string> = new Set(["/agent/identity"]);

/** Whether a request path is served by the API and so carries API-Version. */
export function isApiPath(pathname: string): boolean {
	return (
		pathname === "/api" ||
		pathname.startsWith("/api/") ||
		API_ALIAS_PATHS.has(pathname) ||
		API_DIRECT_PATHS.has(pathname)
	);
}

/** Set the API-Version header on a response for an API path; returns it. */
export function stampApiVersion<T extends Response>(pathname: string, res: T): T {
	if (isApiPath(pathname)) res.headers.set(API_VERSION_HEADER, API_VERSION);
	return res;
}
