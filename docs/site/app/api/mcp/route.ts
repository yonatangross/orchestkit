import { acceptFamily, uaFamily } from "@/lib/agent-surface";
import { reportServerEvents } from "@/lib/analytics-server";
import { SITE } from "@/lib/constants";
import { getDocMarkdown } from "@/lib/doc-markdown";
import { searchDocs } from "@/lib/doc-search";
import { handleMcpPost, rpcError, type RpcRequest } from "@/lib/mcp-json-rpc";
import { negotiateProtocolVersion } from "@/lib/mcp-protocol";
import { mcpTelemetryEvents } from "@/lib/mcp-telemetry";
import { HOST_INSTALLS } from "@/lib/host-installs";
import {
	buildHostSupport,
	buildInstallPicker,
	buildSkillCard,
	hostSupportText,
	installPickerText,
	skillCardText,
} from "@/lib/mcp-cards";
import { SEARCH_RESULTS_HTML, UI_SEARCH_RESULTS } from "@/lib/mcp-ui";
import {
	HOST_SUPPORT_HTML,
	INSTALL_PICKER_HTML,
	SKILL_CARD_HTML,
	UI_HOST_SUPPORT,
	UI_INSTALL_PICKER,
	UI_SKILL_CARD,
} from "@/lib/mcp-ui-cards";

// Stateless MCP server over Streamable HTTP (JSON-RPC 2.0 on POST). Dependency-
// free: MCP's transport is JSON-RPC, so a stateless handler covering
// initialize / tools/list / tools/call is a compliant minimal server. The tools
// wrap the real documentation search, so nothing here is fabricated.
// Spec: https://modelcontextprotocol.io/specification (Streamable HTTP transport)
export const dynamic = "force-dynamic";

const SITE_ORIGIN = new URL(SITE.domain).origin;

// orchestkit_docs_search returns absolute URLs, so orchestkit_docs_get takes
// those as well as paths. Only /docs URLs on this site are accepted, and only
// their pathname is used for the local lookup: caller URLs are never fetched.
function docPathFromInput(input: string): string | null {
	if (!URL.canParse(input)) return input;
	const url = new URL(input);
	return url.origin === SITE_ORIGIN && /^\/docs(\/|$)/.test(url.pathname) ? url.pathname : null;
}

type ToolResult = {
	content: Array<{ type: "text"; text: string }>;
	structuredContent?: unknown;
	_meta?: Record<string, unknown>;
	isError?: boolean;
};

// MCP Apps (ext-apps): a ui:// HTML resource the host renders inline in the
// conversation. The search tool references it via `_meta.ui.resourceUri` and
// returns `structuredContent` the template draws. The shared view element is in
// lib/mcp-app; each view's CSP lives in lib/mcp-ui.ts or lib/mcp-ui-cards.ts.
// `_meta.ui` is what an MCP Apps host builds the frame from (spec 2026-01-26):
// it takes the CSP from these lists, not from the document's meta tag. No view
// loads or requests anything from an outside origin, so both lists are empty.
// Every view draws its own border; the two cards have a copy button.
const NO_ORIGINS = { connectDomains: [], resourceDomains: [] };
const CARD_UI = { csp: NO_ORIGINS, prefersBorder: false, permissions: { clipboardWrite: {} } };

const UI_RESOURCES = [
	{
		uri: UI_SEARCH_RESULTS,
		name: "OrchestKit search results",
		description: "Renders documentation search hits as a clickable list.",
		mimeType: "text/html;profile=mcp-app",
		text: SEARCH_RESULTS_HTML,
		ui: { csp: NO_ORIGINS, prefersBorder: false },
	},
	{
		uri: UI_SKILL_CARD,
		name: "OrchestKit skill card",
		description:
			"Renders one skill as a card: what it does, which plugin ships it, and the install line with a copy button.",
		mimeType: "text/html;profile=mcp-app",
		text: SKILL_CARD_HTML,
		ui: CARD_UI,
	},
	{
		uri: UI_INSTALL_PICKER,
		name: "OrchestKit install picker",
		description:
			"Renders a host picker (Claude Code, Cursor, Codex) that shows the exact install command for the picked host, with a copy button.",
		mimeType: "text/html;profile=mcp-app",
		text: INSTALL_PICKER_HTML,
		ui: CARD_UI,
	},
	{
		uri: UI_HOST_SUPPORT,
		name: "OrchestKit on your host",
		description:
			"Renders what each supported agent host gets, whether hooks run there, and its install command with a copy button.",
		mimeType: "text/html;profile=mcp-app",
		text: HOST_SUPPORT_HTML,
		ui: CARD_UI,
	},
];

// A tool description states what the tool does and what it is for, its input and
// what comes back. It gives no order and names no other tool: the Claude directory
// asks the publisher to confirm that (__tests__/mcp-tool-descriptions.test.ts).
// Names are prefix-namespaced so an agent can select the right one.
//
// `listed: false` = deprecated alias: the tool stays callable on tools/call so
// existing clients keep working, but it is left out of tools/list. The listing
// is deliberately kept to three tools (search, fetch, one more): agent-readiness
// checkers (ora.ai mcp-tool-listing) and new clients should see a small surface.
// orchestkit_install and orchestkit_host_support are covered by the docs pages
// orchestkit_docs_get can fetch (/docs/getting-started/installation and
// /docs/getting-started/hosts), so no capability is lost.
const TOOLS = [
	{
		name: "orchestkit_docs_search",
		title: "Search the docs",
		description:
			"Finds the OrchestKit documentation pages that match a question or a search term. Input: the question or term as plain text. Returns a ranked list of pages, each with its title, URL and a short text snippet.",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", description: "What to search for." },
			},
			required: ["query"],
		},
		// MCP: a tool that returns structuredContent declares its shape, so a
		// client can validate it (orank Usability, SEO gaps row 12).
		outputSchema: {
			type: "object",
			properties: {
				results: {
					type: "array",
					items: {
						type: "object",
						properties: {
							id: { type: "string" },
							title: { type: "string" },
							url: { type: "string" },
							content: { type: "string" },
						},
						required: ["id", "title", "url", "content"],
					},
				},
			},
			required: ["results"],
		},
		// MCP Apps: results render inline via the ui:// template above.
		uiResource: UI_SEARCH_RESULTS,
		run: (args: Record<string, unknown>): ToolResult => {
			const query = String(args.query ?? "").trim();
			if (!query) return errText("Provide a non-empty `query`.");
			const hits = searchDocs(query);
			const textBody =
				hits.length === 0
					? `No documentation matched "${query}". Try broader terms, or list sections at ${SITE.domain}/docs/llms.txt.`
					: hits.map((h) => `- ${h.title}: ${h.url}\n  ${h.content}`).join("\n");
			return {
				content: [{ type: "text", text: textBody }],
				structuredContent: { results: hits },
				_meta: { ui: { resourceUri: UI_SEARCH_RESULTS } },
			};
		},
	},
	{
		name: "orchestkit_docs_get",
		title: "Read a documentation page",
		description:
			"Returns the full text of one OrchestKit documentation page as Markdown. Input: the page path, e.g. '/docs/getting-started/installation', or the page's full URL on orchestkit.dev.",
		inputSchema: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Page path, e.g. /docs/getting-started/installation, or the page's full URL on the same site",
				},
			},
			required: ["path"],
		},
		outputSchema: {
			type: "object",
			properties: {
				path: { type: "string", description: "The page path that was read." },
				markdown: { type: "string", description: "The page as Markdown." },
			},
			required: ["path", "markdown"],
		},
		run: async (args: Record<string, unknown>): Promise<ToolResult> => {
			const input = String(args.path ?? "").trim();
			if (!input) return errText("Provide a `path`, e.g. /docs/foundations/overview.");
			const path = docPathFromInput(input);
			if (path === null) {
				return errText(
					`"${input}" is not an OrchestKit docs URL. Pass a path like /docs/getting-started/installation or a ${SITE.domain}/docs/... URL from orchestkit_docs_search.`,
				);
			}
			const md = await getDocMarkdown(path);
			if (!md) {
				return errText(
					`No page at "${input}". Use orchestkit_docs_search to find a valid path.`,
				);
			}
			return {
				content: [{ type: "text", text: md }],
				structuredContent: { path, markdown: md },
			};
		},
	},
	{
		name: "orchestkit_skill_get",
		title: "View a skill",
		description:
			"Shows one OrchestKit skill as a card, for questions about a skill by name: what it does, which plugin ships it, and the Claude Code install line. Input: the skill name, e.g. 'brainstorm'. An unknown name returns a 'no such skill' card, with the nearest names when there are any.",
		inputSchema: {
			type: "object",
			properties: {
				name: {
					type: "string",
					description: "Skill name, e.g. brainstorm. A leading / or ork: is fine.",
				},
			},
			required: ["name"],
		},
		// One shape per outcome: a found skill, or the nearest names to a miss.
		outputSchema: {
			type: "object",
			properties: {
				found: { type: "boolean" },
				name: { type: "string" },
				description: { type: "string" },
				summary: { type: "string" },
				useWhen: { type: ["string", "null"] },
				plugin: { type: "string", enum: ["ork"] },
				version: { type: "string" },
				invoke: { type: ["string", "null"] },
				installCommand: { type: "string" },
				docsUrl: { type: "string" },
				query: { type: "string" },
				suggestions: { type: "array", items: { type: "string" } },
				browseUrl: { type: "string" },
			},
			required: ["found"],
		},
		uiResource: UI_SKILL_CARD,
		run: (args: Record<string, unknown>): ToolResult => {
			const name = String(args.name ?? "").trim();
			if (!name) return errText("Provide a skill `name`, e.g. brainstorm.");
			const card = buildSkillCard(name);
			return {
				content: [{ type: "text", text: skillCardText(card) }],
				structuredContent: card,
				_meta: { ui: { resourceUri: UI_SKILL_CARD } },
			};
		},
	},
	{
		name: "orchestkit_install",
		title: "Show install instructions",
		description:
			"Shows how to install and set up OrchestKit as a picker: Claude Code, Cursor or Codex, with the install command or repository URL for the picked host and a copy button. Input: an optional host (claude, cursor or codex) to preselect.",
		inputSchema: {
			type: "object",
			properties: {
				host: {
					type: "string",
					enum: ["claude", "cursor", "codex"],
					description: "Host to preselect. Defaults to claude.",
				},
			},
		},
		outputSchema: {
			type: "object",
			properties: {
				selected: { type: "string", enum: ["claude", "cursor", "codex"] },
				hosts: {
					type: "array",
					items: {
						type: "object",
						properties: {
							id: { type: "string" },
							name: { type: "string" },
							what: { type: "string" },
							where: { type: "string" },
							commands: { type: "array", items: { type: "string" } },
							copy: { type: "string" },
							prompt: { type: "boolean" },
							copyLabel: { type: "string" },
							docsUrl: { type: "string" },
						},
						required: ["id", "name", "commands", "copy"],
					},
				},
			},
			required: ["selected", "hosts"],
		},
		uiResource: UI_INSTALL_PICKER,
		listed: false,
		run: (args: Record<string, unknown>): ToolResult => {
			const picker = buildInstallPicker(args.host);
			return {
				content: [{ type: "text", text: installPickerText(picker) }],
				structuredContent: picker,
				_meta: { ui: { resourceUri: UI_INSTALL_PICKER } },
			};
		},
	},
	{
		name: "orchestkit_host_support",
		title: "Compare supported hosts",
		description: `Shows whether OrchestKit works in a given tool and what it gives on each agent host (${HOST_INSTALLS.map((h) => h.name).join(", ")}): what loads, whether hooks run, and the install command or repository URL. Input: an optional host id to preselect.`,
		inputSchema: {
			type: "object",
			properties: {
				host: {
					type: "string",
					enum: HOST_INSTALLS.map((h) => h.id),
					description: "Host to preselect. Defaults to claude.",
				},
			},
		},
		outputSchema: {
			type: "object",
			properties: {
				selected: { type: "string" },
				hosts: {
					type: "array",
					items: {
						type: "object",
						properties: {
							id: { type: "string" },
							name: { type: "string" },
							gets: { type: "string" },
							hooks: { type: "boolean" },
							where: { type: "string" },
							commands: { type: "array", items: { type: "string" } },
							prompt: { type: "boolean" },
							copyLabel: { type: "string" },
							docsUrl: { type: "string" },
						},
						required: ["id", "name", "gets", "hooks", "commands"],
					},
				},
				counts: {
					type: "object",
					properties: {
						skills: { type: "number" },
						agents: { type: "number" },
						hooks: { type: "number" },
					},
				},
				hooksLimit: { type: "string" },
			},
			required: ["selected", "hosts", "hooksLimit"],
		},
		uiResource: UI_HOST_SUPPORT,
		listed: false,
		run: (args: Record<string, unknown>): ToolResult => {
			const support = buildHostSupport(args.host);
			return {
				content: [{ type: "text", text: hostSupportText(support) }],
				structuredContent: support,
				_meta: { ui: { resourceUri: UI_HOST_SUPPORT } },
			};
		},
	},
] as const;

// Telemetry counts these names only: a name a caller made up becomes "unknown".
const TOOL_NAMES: ReadonlySet<string> = new Set(TOOLS.map((t) => t.name));

function errText(value: string): ToolResult {
	return { content: [{ type: "text", text: value }], isError: true };
}

function rpcResult(id: RpcRequest["id"], result: unknown) {
	return { jsonrpc: "2.0" as const, id, result };
}

// Pre-deprecation initialize instructions, kept for the pinned /api/v1/mcp
// surface where the install aliases are still advertised in tools/list.
const INSTRUCTIONS_V1 =
	"Read-only access to the OrchestKit documentation. orchestkit_docs_search takes a question and returns ranked page URLs. orchestkit_docs_get takes one page path and returns that page as Markdown. orchestkit_skill_get returns a skill card, orchestkit_install an install picker (Claude Code, Cursor, Codex), and orchestkit_host_support what each agent host gets and its install command. No tool changes anything.";

const INSTRUCTIONS =
	"Read-only access to the OrchestKit documentation. orchestkit_docs_search takes a question and returns ranked page URLs. orchestkit_docs_get takes one page path and returns that page as Markdown. orchestkit_skill_get takes a skill name and returns a skill card with its install line. Install and per-host details are docs pages (/docs/getting-started/installation, /docs/getting-started/hosts). orchestkit_install and orchestkit_host_support remain callable as deprecated aliases; they are no longer advertised in tools/list. No tool changes anything.";

// advertiseDeprecatedAliases is true only on the pinned /api/v1/mcp route
// (app/api/v1/mcp): the API policy freezes v1 behavior, so that surface still
// lists the install picker and host support tools the current catalog hides.
async function dispatch(
	req: RpcRequest,
	advertiseDeprecatedAliases: boolean,
): Promise<object | null> {
	const params = Array.isArray(req.params) ? undefined : req.params;
	switch (req.method) {
		case "initialize":
			return rpcResult(req.id, {
				protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
				capabilities: {
					tools: { listChanged: false },
					// MCP Apps: ui:// resources rendered inline by the host.
					resources: { listChanged: false },
				},
				serverInfo: { name: `${SITE.name} Docs MCP`, version: SITE.version },
				instructions: advertiseDeprecatedAliases ? INSTRUCTIONS_V1 : INSTRUCTIONS,
			});
		case "ping":
			return rpcResult(req.id, {});
		case "tools/list":
			return rpcResult(req.id, {
				// Only listed tools are advertised; deprecated aliases (listed:
				// false) stay callable on tools/call below. The pinned v1 route
				// advertises them still, per the API stability policy.
				tools: TOOLS.filter(
					(t) => advertiseDeprecatedAliases || !("listed" in t && t.listed === false),
				).map((t) => {
					const ui = "uiResource" in t ? t.uiResource : undefined;
					return {
						name: t.name,
						title: t.title,
						description: t.description,
						inputSchema: t.inputSchema,
						outputSchema: t.outputSchema,
						// Every tool only reads documentation or generated data, so
						// agents can call them without user confirmation.
						annotations: {
							title: t.title,
							readOnlyHint: true,
							destructiveHint: false,
							idempotentHint: true,
							openWorldHint: false,
						},
						// MCP Apps: link the inline UI template for tools that have one.
						...(ui
							? { _meta: { ui: { resourceUri: ui }, "openai/outputTemplate": ui } }
							: {}),
					};
				}),
			});
		case "tools/call": {
			const name = params?.name as string;
			const args = (params?.arguments as Record<string, unknown>) ?? {};
			const tool = TOOLS.find((t) => t.name === name);
			if (!tool) return rpcError(req.id, -32602, `Unknown tool: ${name}`);
			return rpcResult(req.id, await tool.run(args));
		}
		case "resources/list":
			return rpcResult(req.id, {
				resources: UI_RESOURCES.map(({ uri, name, description, mimeType }) => ({
					uri,
					name,
					description,
					mimeType,
				})),
			});
		case "resources/read": {
			const uri = params?.uri as string;
			const resource = UI_RESOURCES.find((r) => r.uri === uri);
			if (!resource) return rpcError(req.id, -32602, `Unknown resource: ${uri}`);
			return rpcResult(req.id, {
				contents: [
					{
						uri: resource.uri,
						mimeType: resource.mimeType,
						text: resource.text,
						_meta: { ui: resource.ui },
					},
				],
			});
		}
		default:
			// Notifications (e.g. notifications/initialized) carry no id — no reply.
			if (req.id === undefined || req.id === null) return null;
			return rpcError(req.id, -32601, `Method not found: ${req.method}`);
	}
}

function makePost(advertiseDeprecatedAliases: boolean) {
	return function POST(request: Request) {
		// Fire-and-forget: `reportServerEvents` hands the send to Next's `after()`,
		// so this adds nothing to the response path. The whole batch goes in ONE
		// ingest POST rather than one per JSON-RPC request.
		return handleMcpPost(
			request,
			(req) => dispatch(req, advertiseDeprecatedAliases),
			(pairs) =>
				reportServerEvents(
					request.headers,
					mcpTelemetryEvents(pairs, TOOL_NAMES, {
						ua_family: uaFamily(request.headers.get("user-agent")),
						accept_family: acceptFamily(request.headers.get("accept") ?? ""),
					}),
				),
		);
	};
}

export const POST = makePost(false);

// Pinned /api/v1/mcp (app/api/v1/mcp/route.ts) freezes the pre-deprecation
// catalog: the install picker and host support aliases stay advertised there.
export const POST_PINNED_V1 = makePost(true);

// This stateless server initiates no server→client messages, so it does not open
// an SSE stream on GET (allowed by the Streamable HTTP spec).
export function GET() {
	return new Response("Method Not Allowed", {
		status: 405,
		headers: { Allow: "POST" },
	});
}

// CORS preflight so browser-based agents can open the transport cross-origin.
// CORS headers are attached globally in next.config.mjs.
export function OPTIONS() {
	return new Response(null, { status: 204 });
}
