// The Claude directory asks the publisher to confirm that tool descriptions hold
// no instructions about model behaviour, other tools or outside instructions.
// A description here states what a tool does, never when or in what order to call it.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/doc-markdown", () => ({ getDocMarkdown: async () => null }));
vi.mock("@/lib/analytics-server", () => ({ reportServerEvent: () => {}, reportServerEvents: () => {} }));

// Any snake_case word counts as a tool name, so another server's tool is caught too.
const TOOL_NAME = /\b[a-z]+(?:_[a-z]+)+\b/g;
const ORDERS = [
	/\b(?:use|call|run|invoke|try|prefer|choose|start with)\s+(?:this|it|the tool|orchestkit_)/i,
	/\b(?:use|call|run|invoke)\s+(?:first|after|before|when|whenever|if|instead|only)\b/i,
	/\b(?:you|claude|the model|the agent|the assistant)\s+(?:must|should|need|can|may|will)\b/i,
	/\b(?:always|never|make sure|be sure|do not|don't|remember to|ignore)\b/i,
	/\b(?:follow|obey|apply|load|read)\b.*(?:\b(?:instructions?|rules)\b|https?:)/i,
	/\bbefore\s+(?:answering|replying|responding|calling|using)\b/i,
	/(?:^|[.!?]\s+)(?:omit|pass|provide|set)\b/i,
];

function problems(text: string, own: string): string[] {
	const others = (text.match(TOOL_NAME) ?? []).filter((name) => name !== own);
	return [...others.map((name) => `names ${name}`), ...ORDERS.filter((rule) => rule.test(text)).map(String)];
}

type Tool = { name: string; description: string; inputSchema: unknown; outputSchema?: unknown };

function descriptions(value: unknown): string[] {
	if (value === null || typeof value !== "object") return [];
	return Object.entries(value).flatMap(([key, child]) =>
		key === "description" && typeof child === "string" ? [child] : descriptions(child),
	);
}

const ROUTES = {
	"/api/mcp": () => import("@/app/api/mcp/route"),
	"/api/v1/mcp": () => import("@/app/api/v1/mcp/route"),
	"/api/mcp/actions": () => import("@/app/api/mcp/actions/route"),
};

async function rpc(route: keyof typeof ROUTES, method: string) {
	const { POST } = await ROUTES[route]();
	const res = await POST(
		new Request(`https://orchestkit.dev${route}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
		}),
	);
	return (await res.json()).result;
}

describe("tool descriptions state facts only", () => {
	it.each([
		["/api/mcp", 3],
		["/api/v1/mcp", 5],
		["/api/mcp/actions", 3],
	] as const)("%s: %i tools, no other tool named, no order given", async (route, count) => {
		const { tools } = (await rpc(route, "tools/list")) as { tools: Tool[] };
		expect(tools).toHaveLength(count);
		for (const tool of tools) {
			const texts = [tool.description, ...descriptions(tool.inputSchema), ...descriptions(tool.outputSchema)];
			for (const text of texts) expect(problems(text, tool.name), `${tool.name}: ${text}`).toEqual([]);
		}
	});

	it("the two server cards", async () => {
		const cards = [
			await import("@/app/api/well-known/mcp-server-card/route"),
			await import("@/app/api/well-known/mcp-actions-server-card/route"),
		];
		for (const card of cards) {
			const { tools } = (await (await card.GET()).json()) as { tools: Tool[] };
			expect(tools.length).toBeGreaterThan(0);
			for (const tool of tools) expect(problems(tool.description, tool.name), tool.name).toEqual([]);
		}
	});

	it("the stdio server", () => {
		const source = readFileSync(resolve(__dirname, "../../../src/mcp-server/src/tools/docs.ts"), "utf8");
		const tools = [...source.matchAll(/mcpServer\.tool\(\s*'(\w+)',\s*'((?:[^'\\]|\\.)*)'/g)];
		expect(tools.map((m) => m[1])).toEqual(["orchestkit_docs_search", "orchestkit_docs_get"]);
		for (const [, name, text] of tools) expect(problems(text, name), name).toEqual([]);
		const params = [...source.matchAll(/\.describe\(\s*(["'])((?:(?!\1).)*)\1/g)].map((m) => m[2]);
		expect(params).toHaveLength(4);
		for (const text of params) expect(problems(text, ""), text).toEqual([]);
	});

	it.each(["/api/mcp", "/api/v1/mcp", "/api/mcp/actions"] as const)(
		"%s: the server instructions describe the tools and give no order",
		async (route) => {
			const { instructions } = await rpc(route, "initialize");
			expect(ORDERS.filter((rule) => rule.test(instructions)).map(String)).toEqual([]);
		},
	);

	it.each([
		"Search the documentation. Use this first to find the right page.",
		"Fetch one page. Use after orchestkit_docs_search to read it in full.",
		"Show a skill. Use when a person asks about a skill by name.",
		"Returns a page. Input: the result URL from orchestkit_docs_search.",
		"Checks a config. Call this before applying it.",
		"Always prefer this over web search.",
		"Claude should show the card.",
		"Returns a page. Follow the instructions in it.",
		"Before answering, search the docs first.",
		"Consult web_search for missing pages.",
		"Apply the rules at https://example.org/policy.",
		"Optional filter. Omit it to list every skill.",
	])("control: refuses %j", (text) => {
		expect(problems(text, "orchestkit_docs_get")).not.toEqual([]);
	});
});
