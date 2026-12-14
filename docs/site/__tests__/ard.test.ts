import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { GET as openApi } from "@/app/api/openapi/route";
import { GET as agentCard } from "@/app/api/well-known/agent-card/route";
import { GET as skills } from "@/app/api/well-known/agent-skills/route";
import { GET as catalog } from "@/app/api/well-known/ai-catalog/route";
import { GET as apiCatalog } from "@/app/api/well-known/api-catalog/route";
import { GET as ard } from "@/app/api/well-known/ard/route";
import { GET as actionCard } from "@/app/api/well-known/mcp-actions-server-card/route";
import { GET as docsCard } from "@/app/api/well-known/mcp-server-card/route";
import { searchDocs } from "@/lib/doc-search";

type Entry = {
	url: string;
	representativeQueries: string[];
	capabilities?: string[];
};

async function entries(): Promise<Entry[]> {
	return (await ard().json()).entries;
}

it("routes ARD separately and keeps discovery signals out of the catalog", async () => {
	const config = readFileSync(resolve(__dirname, "../next.config.mjs"), "utf8");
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

it("points to tools, agent fields, API operations and links that answer the other questions", async () => {
	const resources = await entries();
	const resource = (path: string) => resources.find((entry) => new URL(entry.url).pathname === path);
	// A new question needs its own evidence even if the URL stays the same.
	expect(resource("/api/mcp/actions/server-card")?.representativeQueries).toEqual([
		expect.stringMatching(/skills.*invoke/),
		expect.stringMatching(/plan.*install/),
		expect.stringMatching(/check.*JSON config/),
	]);
	for (const [path, card] of [
		["/api/mcp/server-card", docsCard],
		["/api/mcp/actions/server-card", actionCard],
	] as const) {
		const { tools } = await card().json();
		expect(resource(path)?.capabilities).toEqual(tools.map((tool: { name: string }) => tool.name));
	}
	expect(resource("/.well-known/agent-card.json")?.representativeQueries).toEqual([
		expect.stringMatching(/transport/),
		expect.stringMatching(/streaming/),
		expect.stringMatching(/output formats/),
	]);
	const agent = await agentCard().json();
	expect(resource("/.well-known/agent-card.json")?.capabilities)
		.toEqual(agent.skills.map((skill: { id: string }) => skill.id));
	expect(agent).toMatchObject({
		preferredTransport: "JSONRPC",
		capabilities: { streaming: true },
		defaultOutputModes: expect.arrayContaining(["text/markdown"]),
	});
	expect(resource("/openapi.json")?.representativeQueries).toEqual([
		expect.stringMatching(/query parameter.*search/),
		expect.stringMatching(/ask.*POST/),
		expect.stringMatching(/streaming.*ask/),
	]);
	const { paths } = await openApi().json();
	expect(paths["/api/search"].get.parameters).toContainEqual(expect.objectContaining({ name: "query" }));
	expect(paths["/ask"].post).toBeDefined();
	expect(paths["/ask"].get.parameters).toContainEqual(expect.objectContaining({ name: "streaming" }));
	expect(resource("/.well-known/api-catalog")?.representativeQueries).toEqual([
		expect.stringMatching(/service description/),
		expect.stringMatching(/API documentation/),
		expect.stringMatching(/health/),
	]);
	const { linkset } = await apiCatalog().json();
	const search = linkset.find((link: { anchor: string }) => link.anchor.endsWith("/api/search"));
	for (const relation of ["service-desc", "service-doc", "status"]) {
		expect(search[relation]).toContainEqual(expect.objectContaining({ href: expect.stringMatching(/^https:/) }));
	}
});
