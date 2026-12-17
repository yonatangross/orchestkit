import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { POST as actions } from "@/app/api/mcp/actions/route";
import { GET as openApi } from "@/app/api/openapi/route";
import { GET as agentCard } from "@/app/api/well-known/agent-card/route";
import { GET as skills } from "@/app/api/well-known/agent-skills/route";
import { GET as catalog } from "@/app/api/well-known/ai-catalog/route";
import { GET as apiCatalog } from "@/app/api/well-known/api-catalog/route";
import { GET as ard } from "@/app/api/well-known/ard/route";
import { GET as actionCard } from "@/app/api/well-known/mcp-actions-server-card/route";
import { GET as docsCard } from "@/app/api/well-known/mcp-server-card/route";
import { searchDocs } from "@/lib/doc-search";

vi.mock("@/lib/analytics-server", () => ({ reportServerEvent: vi.fn(), reportServerEvents: vi.fn() }));

type Entry = {
	url: string;
	representativeQueries: string[];
	capabilities?: string[];
};

async function entries(): Promise<Entry[]> {
	return (await ard().json()).entries;
}

it("routes ARD separately and keeps discovery signals out of the catalog", async () => {
	const config = readFileSync(resolve(__dirname, "../lib/site-http-rules.mjs"), "utf8");
	expect(config).toMatch(/source: "\/\.well-known\/ard\.json",\s*destination: "\/api\/well-known\/ard"/);
	const plain = await catalog().json();
	const enriched = await entries();
	expect(enriched.map((entry) => entry.url)).toEqual(plain.entries.map((entry: Entry) => entry.url));
	for (const entry of plain.entries) {
		expect(entry).not.toHaveProperty("representativeQueries");
		expect(entry).not.toHaveProperty("capabilities");
	}
	for (const { representativeQueries: queries } of enriched) {
		expect(queries.length).toBeGreaterThanOrEqual(3);
		expect(queries.length).toBeLessThanOrEqual(5);
		expect(new Set(queries).size).toBe(queries.length);
		for (const question of queries) expect(question).toMatch(/^\S.+\?$/);
	}
});

it("finds the intended document or indexed skill for each published search", async () => {
	const index = await skills().json();
	const targets = new Map([
		["/api/mcp/server-card", [
			"/docs/skills/writing-skills",
			"/docs/getting-started/installation",
			"/docs/memory/graph-memory",
		]],
		["/.well-known/agent-skills/index.json", ["commit", "fix-issue", "brainstorm"]],
	]);
	const resources = await entries();
	for (const [path, answers] of targets) {
		const questions = resources.find((entry) => new URL(entry.url).pathname === path)?.representativeQueries ?? [];
		expect(questions, path).toHaveLength(answers.length);
		answers.forEach((answer, i) => {
			const question = questions[i];
			const isSkill = !answer.startsWith("/");
			if (isSkill) expect(index.skills).toContainEqual(expect.objectContaining({ name: answer }));
			expect(searchDocs(question, 3).map((hit) => hit.id), question)
				.toContain(isSkill ? "/docs/reference/skills/" + answer : answer);
		});
	}
});

async function callAction(name: string, args: Record<string, unknown> = {}): Promise<string> {
	const response = await actions(new Request("https://orchestkit.dev/api/mcp/actions", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
	}));
	return (await response.json()).result.content[0].text;
}

it("answers every other question, word for word, from the resource that publishes it", async () => {
	const resources = await entries();
	const agent = await agentCard().json();
	const { paths } = await openApi().json();
	const { linkset } = await apiCatalog().json();
	const search = linkset.find((link: { anchor: string }) => link.anchor.endsWith("/api/search"));
	const links = (relation: string) => search[relation].map((link: { href: string }) => link.href);

	// One row per published question. A reworded or new question has no row and fails.
	const evidence: Record<string, [string, () => unknown][]> = {
		"/api/mcp/actions/server-card": [
			["Which skills can I invoke directly?", async () =>
				expect(await callAction("orchestkit_list_skills")).toMatch(/^- \*\*commit\*\*: /m)],
			["How can I plan an OrchestKit install without running it?", async () =>
				expect(await callAction("orchestkit_install_plan")).toContain("claude plugin")],
			["Can I check a JSON config fragment before using it?", async () =>
				expect(await callAction("orchestkit_doctor_check", { config: '{"hooks":{}}', type: "hooks" })).toContain("Status:")],
		],
		"/.well-known/agent-card.json": [
			["Which transport does the OrchestKit agent prefer?", () => expect(agent.preferredTransport).toBe("JSONRPC")],
			["Does the agent support streaming?", () => expect(agent.capabilities.streaming).toBe(true)],
			["What output formats can the agent return?", () => expect(agent.defaultOutputModes).toContain("text/markdown")],
		],
		"/openapi.json": [
			["Which query parameter does the documentation search endpoint accept?", () =>
				expect(paths["/api/search"].get.parameters).toContainEqual(expect.objectContaining({ name: "query", in: "query" }))],
			["Can I send a question to /ask with POST?", () => expect(paths["/ask"].post.requestBody).toBeDefined()],
			["How do I request a streaming answer from /ask?", () =>
				expect(paths["/ask"].get.parameters).toContainEqual(expect.objectContaining({ name: "streaming" }))],
		],
		"/.well-known/api-catalog": [
			["Where is the service description for the search API?", () => expect(links("service-desc")).toEqual(["https://orchestkit.dev/api/openapi"])],
			["Where can I read the search API documentation?", () => expect(links("service-doc")).toContain("https://orchestkit.dev/docs")],
			["Which URL reports the health of the search service?", () => expect(links("status")).toEqual(["https://orchestkit.dev/api/health"])],
		],
	};
	for (const [path, rows] of Object.entries(evidence)) {
		const entry = resources.find(({ url }) => new URL(url).pathname === path);
		expect(entry?.representativeQueries, path).toEqual(rows.map(([question]) => question));
		for (const [, answer] of rows) await answer();
	}
});

it("lists the tools and skills the cards really offer", async () => {
	const resources = await entries();
	const capabilities = (path: string) => resources.find(({ url }) => new URL(url).pathname === path)?.capabilities;
	for (const [path, card] of [
		["/api/mcp/server-card", docsCard],
		["/api/mcp/actions/server-card", actionCard],
	] as const) {
		const { tools } = await card().json();
		expect(capabilities(path)).toEqual(tools.map((tool: { name: string }) => tool.name));
	}
	const agent = await agentCard().json();
	expect(capabilities("/.well-known/agent-card.json")).toEqual(agent.skills.map((skill: { id: string }) => skill.id));
});
