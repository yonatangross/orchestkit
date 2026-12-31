// OpenAPI `paths` for the public docs API — referenced from
// app/api/openapi/route.ts. Each operation describes a route handler under
// app/api/ (or /ask via rewrite). Hand-written, nothing checks the two agree, so change both together.
//
// NOTE: responses and query parameters are deliberately INLINE (shared via consts
// here, so the serialized spec repeats them per operation). Agent-readiness
// scanners (e.g. ora.ai) do not resolve response/parameter-level $refs — a
// `$ref`'d 200 counts as "no response schema" and a `$ref`'d cursor param as
// "no pagination". Schema-level $refs (#/components/schemas/*) are fine.

import { ASK_STREAM_DESCRIPTION, DEPRECATION_HEADER_REFS, RATE_LIMIT_HEADER_REFS, VERSION_HEADER_REF } from "./components";

const VERSION_PARAM = { $ref: "#/components/parameters/ApiVersion" } as const;

const PROBLEM_RESPONSE = {
	headers: VERSION_HEADER_REF,
	description:
		"Error using the RFC 9457 Problem Details shape, served as application/json.",
	content: {
		"application/json": {
			schema: { $ref: "#/components/schemas/Problem" },
		},
	},
} as const;

const BAD_REQUEST_RESPONSE = {
	...PROBLEM_RESPONSE,
	description:
		"Bad request (RFC 9457). For malformed or later API-Version dates, supported_versions contains the current revision date.",
} as const;

const TOO_MANY_REQUESTS_RESPONSE = {
	description:
		"Rate limit exceeded (RFC 9457 Problem Details body). Honor `Retry-After` before retrying.",
	headers: {
		...VERSION_HEADER_REF,
		"Retry-After": {
			description: "Seconds to wait before retrying.",
			schema: { type: "integer" },
		},
		...RATE_LIMIT_HEADER_REFS,
	},
	content: {
		"application/json": {
			schema: { $ref: "#/components/schemas/Problem" },
		},
	},
} as const;

const IDEMPOTENCY_KEY_HEADER = {
	"Idempotency-Key": {
		description: "Echo of the request's Idempotency-Key, when sent.",
		schema: { type: "string" },
	},
} as const;

const ASK_OK_RESPONSE = {
	description: "Structured answer with matching documentation.",
	headers: {
		...VERSION_HEADER_REF,
		...IDEMPOTENCY_KEY_HEADER,
		...RATE_LIMIT_HEADER_REFS,
	},
	content: {
		"application/json": {
			schema: { $ref: "#/components/schemas/AskResponse" },
		},
		"text/event-stream": {
			schema: {
				type: "string",
				description: ASK_STREAM_DESCRIPTION,
			},
		},
	},
} as const;

const IDEMPOTENCY_KEY_PARAM = {
	name: "Idempotency-Key",
	in: "header",
	required: false,
	description:
		"Client-chosen key for correlating retries. Every endpoint is a read (naturally idempotent); the key is echoed back in the response's `Idempotency-Key` header.",
	schema: { type: "string", maxLength: 255 },
} as const;

const LIMIT_PARAM = {
	name: "limit",
	in: "query",
	required: false,
	description:
		"Page size for cursor-based pagination. Omit for all results. The total before pagination is returned in the `X-Total-Count` response header.",
	schema: { type: "integer", minimum: 1, maximum: 100 },
} as const;

const ASK_LIMIT_PARAM = {
	name: "limit",
	in: "query",
	required: false,
	description: "Maximum number of matching documentation results to return.",
	schema: { type: "integer", minimum: 1, maximum: 100, default: 10 },
} as const;

const CURSOR_PARAM = {
	name: "cursor",
	in: "query",
	required: false,
	description:
		'Opaque pagination cursor from a previous response\'s `X-Next-Cursor` header (or `Link: rel="next"`). Omit for the first page. Cursor-based: page contents do not drift between requests.',
	schema: { type: "string" },
} as const;

const ASK_RESPONSES = {
	"200": ASK_OK_RESPONSE,
	"400": BAD_REQUEST_RESPONSE,
	"429": TOO_MANY_REQUESTS_RESPONSE,
	"500": PROBLEM_RESPONSE,
} as const;

export const OPENAPI_PATHS = {
	"/api/search": {
		get: {
			operationId: "searchDocs",
			summary: "Full-text search across the documentation",
			description:
				'Returns documentation pages matching a search term, ranked by relevance. Use this to find the right doc before fetching its Markdown. Paginate with `limit` + the opaque `cursor` from `X-Next-Cursor` (or the `Link: rel="next"` header).',
			tags: ["search"],
			parameters: [
				VERSION_PARAM,
				{
					name: "query",
					in: "query",
					required: true,
					description: "Search term, e.g. 'install' or 'memory'.",
					schema: { type: "string", minLength: 1 },
				},
				LIMIT_PARAM,
				CURSOR_PARAM,
				{
					name: "tag",
					in: "query",
					required: false,
					description:
						"Filter by content type: docs | skill | agent | hook | composition.",
					schema: {
						type: "string",
						enum: ["docs", "skill", "agent", "hook", "composition"],
					},
				},
			],
			responses: {
				"200": {
					description: "Ranked search results (one page).",
					headers: {
						...VERSION_HEADER_REF,
						"X-Total-Count": {
							description: "Total matches before pagination was applied.",
							schema: { type: "integer" },
						},
						"X-Next-Cursor": {
							description: "Opaque cursor for the next page; absent on the last page.",
							schema: { type: "string" },
						},
						Link: {
							description:
								'RFC 8288 web link to the next page (`rel="next"`); absent on the last page.',
							schema: { type: "string" },
						},
						...RATE_LIMIT_HEADER_REFS,
						Deprecation: DEPRECATION_HEADER_REFS.Deprecation,
						Sunset: DEPRECATION_HEADER_REFS.Sunset,
					},
					content: {
						"application/json": {
							schema: {
								type: "array",
								items: { $ref: "#/components/schemas/SearchResult" },
							},
						},
					},
				},
				"400": BAD_REQUEST_RESPONSE,
				"429": TOO_MANY_REQUESTS_RESPONSE,
				"500": PROBLEM_RESPONSE,
			},
		},
	},
	"/ask": {
		get: {
			operationId: "askQuestionGet",
			summary: "Find documentation matching a question (NLWeb, GET)",
			description:
				"NLWeb endpoint, GET form. Pass the natural-language question as `?query=` (aliases: `q`, `question`). Returns matching documentation as structured JSON with a `_meta` block. Pass `?streaming=true` (or `Accept: text/event-stream`) to stream results as Server-Sent Events. " + ASK_STREAM_DESCRIPTION,
			tags: ["ask"],
			parameters: [
				VERSION_PARAM,
				{
					name: "query",
					in: "query",
					required: false,
					description: "Omit the query or leave it blank for empty results and a usage hint.",
					schema: { type: "string" },
				},
				{
					name: "mode",
					in: "query",
					required: false,
					description: "Only list results are available. Legacy summarize and generate requests still return matches. JSON can echo the requested mode. Streaming reports UNSUPPORTED_MODE before listing matches.",
					schema: {
						type: "string",
						enum: ["list", "summarize", "generate"],
						default: "list",
					},
				},
				{
					name: "streaming",
					in: "query",
					required: false,
					description: "Set to `true` for an SSE stream instead of a JSON document.",
					schema: { type: "boolean", default: false },
				},
				ASK_LIMIT_PARAM,
				IDEMPOTENCY_KEY_PARAM,
			],
			responses: ASK_RESPONSES,
		},
		post: {
			operationId: "askQuestion",
			summary: "Find documentation matching a question (NLWeb, POST)",
			description:
				"NLWeb endpoint. Accepts a natural-language query (JSON or form-encoded body) and returns matching documentation as structured JSON (with a `_meta` block). Send `Accept: text/event-stream`, `streaming: true`, or `prefer.streaming: true` to stream results as Server-Sent Events. " + ASK_STREAM_DESCRIPTION,
			tags: ["ask"],
			parameters: [VERSION_PARAM, ASK_LIMIT_PARAM, IDEMPOTENCY_KEY_PARAM],
			requestBody: {
				required: false,
				content: {
					"application/json": {
						schema: { $ref: "#/components/schemas/AskRequest" },
					},
					"application/x-www-form-urlencoded": {
						schema: { $ref: "#/components/schemas/AskRequest" },
					},
				},
			},
			responses: {
				...ASK_RESPONSES,
				"415": PROBLEM_RESPONSE,
			},
		},
	},
	"/api/md/batch": {
		post: {
			operationId: "batchGetMarkdown",
			summary: "Fetch up to 20 documentation pages as Markdown in one request",
			description:
				"Batch read: pass an array of doc URL paths (e.g. `/docs/getting-started/installation`) and receive each page's Markdown in a single response. Per-path failures are reported inline so one bad path does not fail the batch. Reads are idempotent; an `Idempotency-Key` header is echoed back. **Async-job pattern (RFC 7240):** send `Prefer: respond-async` (or `?async=1`) to receive `202 Accepted` with a `Location` header pointing at `/api/jobs/{jobId}`; poll that URL for the job status and result. Jobs are stateless and deterministic: they complete by the first poll. If the paths cannot fit in a job token, async submission returns `400`; split the paths into smaller batches or use synchronous mode.",
			tags: ["docs"],
			parameters: [VERSION_PARAM, IDEMPOTENCY_KEY_PARAM],
			requestBody: {
				required: true,
				content: {
					"application/json": {
						schema: { $ref: "#/components/schemas/BatchMarkdownRequest" },
					},
				},
			},
			responses: {
				"200": {
					description: "Per-path results, in request order.",
					headers: { ...VERSION_HEADER_REF, ...IDEMPOTENCY_KEY_HEADER, ...RATE_LIMIT_HEADER_REFS, ...DEPRECATION_HEADER_REFS },
					content: {
						"application/json": {
							schema: { $ref: "#/components/schemas/BatchMarkdownResponse" },
						},
					},
				},
				"202": {
					description:
						"Async accepted (when `Prefer: respond-async` or `?async=1` is sent). `Location` points at the job status URL.",
					headers: {
						...VERSION_HEADER_REF,
						...IDEMPOTENCY_KEY_HEADER,
						...RATE_LIMIT_HEADER_REFS,
						Location: {
							description: "Job status URL (`/api/jobs/{jobId}`).",
							schema: { type: "string" },
						},
					},
					content: {
						"application/json": {
							schema: {
								type: "object",
								properties: {
									job_id: { type: "string" },
									status: { type: "string", enum: ["accepted"] },
									status_url: { type: "string" },
								},
								required: ["job_id", "status", "status_url"],
							},
						},
					},
				},
				"400": BAD_REQUEST_RESPONSE,
				"429": TOO_MANY_REQUESTS_RESPONSE,
				"500": PROBLEM_RESPONSE,
			},
		},
	},
	"/api/jobs/{jobId}": {
		get: {
			operationId: "getJobStatus",
			summary: "Async-job status + result",
			description:
				"Poll target for the `Prefer: respond-async` flow on `POST /api/md/batch`. Job ids are stateless: they encode the deterministic read-only request, so this endpoint executes it idempotently and a valid job always reports `completed` with its result inline. Unknown or malformed ids return an RFC 9457 problem with status 404.",
			tags: ["docs"],
			parameters: [
				VERSION_PARAM,
				{
					name: "jobId",
					in: "path",
					required: true,
					description: "Job id issued by the 202 response of `POST /api/md/batch`.",
					schema: { type: "string" },
				},
			],
			responses: {
				"200": {
					description: "Job state; `completed` jobs carry the result inline.",
					headers: { ...VERSION_HEADER_REF, ...RATE_LIMIT_HEADER_REFS, ...DEPRECATION_HEADER_REFS },
					content: {
						"application/json": {
							schema: {
								type: "object",
								properties: {
									job_id: { type: "string" },
									status: { type: "string", enum: ["completed"] },
									result: { $ref: "#/components/schemas/BatchMarkdownResponse" },
								},
								required: ["job_id", "status", "result"],
							},
						},
					},
				},
				"400": BAD_REQUEST_RESPONSE,
				"404": PROBLEM_RESPONSE,
				"429": TOO_MANY_REQUESTS_RESPONSE,
				"500": PROBLEM_RESPONSE,
			},
		},
	},
	"/api/health": {
		get: {
			operationId: "getHealth",
			summary: "Liveness check",
			description: "Returns 200 with service name and version when serving.",
			tags: ["meta"],
			parameters: [VERSION_PARAM],
			responses: {
				"200": {
					headers: VERSION_HEADER_REF,
					description: "Service is serving.",
					content: {
						"application/json": {
							schema: {
								type: "object",
								properties: {
									status: { type: "string", examples: ["ok"] },
									service: { type: "string" },
									version: { type: "string" },
								},
								required: ["status"],
							},
						},
					},
				},
				"400": BAD_REQUEST_RESPONSE,
				"503": PROBLEM_RESPONSE,
			},
		},
	},
	"/agent/identity": {
		// Lives outside /api, so the v1 alias server does not apply to it.
		servers: [{ url: "https://orchestkit.dev", description: "Production" }],
		post: {
			operationId: "registerAgentIdentity",
			summary: "Register an optional agent identity (auth.md identity endpoint)",
			description:
				'Identity is optional on this API. `{"type":"anonymous"}` returns a service-signed identity assertion (30-day JWT) that carries no scope an anonymous caller lacks. `{"type":"identity_assertion"}` with an assertion this origin issued re-registers and keeps the registration id. `service_auth` is not offered and answers `service_auth_not_enabled`. Registration errors use the OAuth `error` / `error_description` envelope. Advertised from /.well-known/oauth-authorization-server (agent_auth.identity_endpoint).',
			tags: ["identity"],
			requestBody: {
				required: true,
				content: {
					"application/json": {
						schema: {
							type: "object",
							properties: {
								type: {
									type: "string",
									enum: ["anonymous", "identity_assertion", "service_auth"],
								},
								assertion_type: {
									type: "string",
									examples: ["urn:ietf:params:oauth:token-type:id-jag"],
								},
								assertion: { type: "string" },
							},
							required: ["type"],
						},
					},
				},
			},
			responses: {
				"201": {
					headers: VERSION_HEADER_REF,
					description: "Anonymous registration created.",
					content: {
						"application/json": {
							schema: { $ref: "#/components/schemas/AgentRegistration" },
						},
					},
				},
				"200": {
					headers: VERSION_HEADER_REF,
					description: "Re-registration with an assertion this origin issued.",
					content: {
						"application/json": {
							schema: { $ref: "#/components/schemas/AgentRegistration" },
						},
					},
				},
				"400": {
					headers: VERSION_HEADER_REF,
					description:
						"Registration error: invalid_request, unsupported_assertion_type, invalid_issuer, invalid_signature, expired, service_auth_not_enabled.",
					content: {
						"application/json": {
							schema: {
								type: "object",
								properties: {
									error: { type: "string" },
									error_description: { type: "string" },
								},
								required: ["error"],
							},
						},
					},
				},
				"429": TOO_MANY_REQUESTS_RESPONSE,
			},
		},
		get: {
			operationId: "getAgentIdentity",
			summary: "Read the registration behind a presented identity assertion",
			description:
				"The one protected endpoint on this origin. With a valid bearer it echoes the registration. Without one it answers 401 with `WWW-Authenticate: Bearer realm=..., resource_metadata=...` (RFC 9728). A bearer this origin did not issue, or one that expired, is 401 with `error=\"invalid_token\"` on this and every other path.",
			tags: ["identity"],
			security: [{ agentIdentity: [] }],
			responses: {
				"200": {
					headers: VERSION_HEADER_REF,
					description: "The registration behind the bearer.",
					content: {
						"application/json": {
							schema: {
								type: "object",
								properties: {
									registration_id: { type: "string" },
									registration_type: { type: "string" },
									scopes: { type: "array", items: { type: "string" } },
									issued_at: { type: "string", format: "date-time" },
									assertion_expires: { type: "string", format: "date-time" },
									issuer: { type: "string", format: "uri" },
								},
								required: ["registration_id", "registration_type", "scopes"],
							},
						},
					},
				},
				"401": {
					description:
						"No bearer, or a bearer this origin did not issue. Carries WWW-Authenticate with resource_metadata.",
					headers: {
						...VERSION_HEADER_REF,
						"WWW-Authenticate": {
							schema: { type: "string" },
							description:
								'Bearer realm="OrchestKit Docs API", [error="invalid_token", error_description="..."], resource_metadata="https://orchestkit.dev/.well-known/oauth-protected-resource"',
						},
					},
					content: {
						"application/json": {
							schema: { $ref: "#/components/schemas/Problem" },
						},
					},
				},
				"429": TOO_MANY_REQUESTS_RESPONSE,
			},
		},
	},
} as const;
