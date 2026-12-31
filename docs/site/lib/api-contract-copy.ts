export const API_ACCESS =
	"You need no credentials except for GET /agent/identity, which requires the bearer token for the registration you want to read.";

export const API_ERRORS =
	"JSON API errors use RFC 9457 Problem Details with two exceptions. POST /agent/identity returns OAuth error fields for registration failures. The MCP server returns JSON RPC errors for invalid calls.";
