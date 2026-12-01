// The agents view: a short Markdown document in the home page's HTML, built from
// the same data as the humans view.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARNESS_MARKS } from "@/components/audience/agent-mark-data";
import { AgentsView } from "@/components/audience/agents-view";
import { POST } from "@/app/api/mcp/route";
import { TAKE_SKILLS } from "@/lib/agent-take";
import { AGENTS_VIEW_MAX_BYTES, DOCS_MCP, buildAgentsViewMarkdown } from "@/lib/agents-view";
import { COUNTS, SITE } from "@/lib/constants";
import { resetHarness } from "@/lib/harness";
import { HOME_RECIPES } from "@/lib/home-recipes";
import { HOST_INSTALLS, HOST_INSTALL_BY_ID } from "@/lib/host-installs";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/search-beacon", () => ({ track }));
// The MCP route reads the docs corpus; only its tool list is asked for here.
vi.mock("@/lib/doc-markdown", () => ({ getDocMarkdown: async () => null }));
vi.mock("@/lib/doc-search", () => ({ searchDocs: () => [] }));

const writeText = vi.fn(() => Promise.resolve());

beforeEach(() => {
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	resetHarness();
	window.history.replaceState(null, "", "/");
	track.mockClear();
	writeText.mockClear();
});

const markdown = buildAgentsViewMarkdown();

describe("agents view document", () => {
	it("stays within 8 KB", () => {
		const bytes = new TextEncoder().encode(markdown).length;
		expect(bytes).toBeGreaterThan(500);
		expect(bytes).toBeLessThanOrEqual(AGENTS_VIEW_MAX_BYTES);
	});

	it("states the same counts, install command, hosts, skills and recipes as the page", () => {
		expect(markdown).toContain(`${COUNTS.skills} skills, ${COUNTS.agents} agents, ${COUNTS.hooks} hooks`);
		expect(markdown).toContain(SITE.installCommand);
		for (const host of HOST_INSTALLS.slice(1)) expect(markdown).toContain(`- ${host.name}: `);
		for (const skill of TAKE_SKILLS) expect(markdown).toContain(`- ${skill.id}: ${skill.what}`);
		for (const recipe of HOME_RECIPES) expect(markdown).toContain(`${SITE.domain}${recipe.href}`);
	});

	it("gives each harness its own install, within the same size", () => {
		for (const host of HOST_INSTALLS) {
			const own = buildAgentsViewMarkdown(host.id);
			expect(own).toContain(`## Install (${host.name})`);
			expect(own).toContain(host.copy ?? host.commands.join("\n"));
			expect(own).not.toContain(`- ${host.name}: `);
			expect(new TextEncoder().encode(own).length).toBeLessThanOrEqual(AGENTS_VIEW_MAX_BYTES);
		}
		expect(buildAgentsViewMarkdown("claude")).toBe(markdown);
	});

	it("is Markdown with frontmatter, closed fences and no relative links", () => {
		expect(markdown.startsWith("---\ntitle: ")).toBe(true);
		expect(markdown).toContain(`canonical: ${SITE.domain}\n`);
		expect(markdown.split("\n").filter((line) => line === "```").length % 2).toBe(0);
		expect(markdown).not.toMatch(/\]\(\//);
	});

	it("counts the docs MCP tools the server really lists", async () => {
		const response = await POST(
			new Request(`${SITE.domain}/api/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			}),
		);
		const body = (await response.json()) as { result: { tools: unknown[] } };
		expect(body.result.tools).toHaveLength(DOCS_MCP.toolCount);
	});
});

describe("AgentsView", () => {
	const view = () =>
		render(<AgentsView mcpCommand={DOCS_MCP.command} mcpToolCount={DOCS_MCP.toolCount} />);
	const markOf = (name: string) => screen.getByRole("button", { name }).querySelector("svg")?.getAttribute("data-mark");

	it("renders every line of the document and no card widget", () => {
		const { container } = view();
		const rows = [...container.querySelectorAll("#agents-view-markdown > div")];
		expect(rows.map((row) => row.textContent).join("\n")).toBe(markdown);
		expect(container.textContent).not.toContain("Take it to your agent");
		expect(container.querySelector("a")).toBeNull();
		expect(container.querySelector("h1")).toBeNull();
	});

	it("opens the collapsed document", () => {
		view();
		const more = screen.getByRole("button", { name: "Show all" });
		expect(more.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(more);
		expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
	});

	it("copies the page and the MCP command, and tracks each copy", async () => {
		view();
		fireEvent.click(screen.getByRole("button", { name: "Copy page · Claude Code" }));
		await act(async () => {});
		fireEvent.click(screen.getByRole("button", { name: "Copy the MCP command" }));
		await act(async () => {});
		expect(writeText.mock.calls).toEqual([[markdown], [DOCS_MCP.command]]);
		expect(track.mock.calls).toEqual([
			["agent_view_copied", { site: "orchestkit", item: "page", agent: "claude" }],
			["agent_view_copied", { site: "orchestkit", item: "mcp" }],
		]);
	});

	it("copies the picked harness's page under its logo; the MCP command keeps Claude's", async () => {
		const { container } = view();
		fireEvent.click(screen.getByRole("radio", { name: "Cursor" }));
		expect(markOf("Copy page · Cursor")).toBe(HARNESS_MARKS.cursor);
		expect(markOf("Copy the MCP command")).toBe(HARNESS_MARKS.claude);
		expect(container.querySelector("#agents-view-markdown")?.textContent).toContain(
			`## Install (${HOST_INSTALL_BY_ID.cursor.name})`,
		);
		fireEvent.click(screen.getByRole("button", { name: "Copy page · Cursor" }));
		await act(async () => {});
		expect(writeText).toHaveBeenCalledWith(buildAgentsViewMarkdown("cursor"));
		// Another harness has not been copied yet.
		fireEvent.click(screen.getByRole("radio", { name: "Pi" }));
		expect(screen.getByRole("button", { name: "Copy page · Pi" })).toBeTruthy();
	});
});

describe("home page wiring", () => {
	const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
	const page = read("app/(home)/page.tsx");

	it("puts both views in the same page, the agents panel marked data-nosnippet", () => {
		expect(page).toContain('<main data-audience-page="">');
		expect(page).toContain('<div data-audience-panel="agents" data-nosnippet="">');
		expect(page).toContain("<TakeItWidget />");
		// The server never branches on the view: that would be two pages at one URL.
		expect(page).not.toMatch(/export default async function HomePage\(\s*\{/);
	});

	it("leaves the canonical bare and the User-Agent Markdown routing alone", () => {
		expect(read("middleware.ts")).not.toMatch(/ork-audience|view=agents|data-audience/);
	});

	it("sets the view before paint from the root layout", () => {
		expect(read("app/layout.tsx")).toContain("__html: AUDIENCE_SCRIPT");
	});
});
