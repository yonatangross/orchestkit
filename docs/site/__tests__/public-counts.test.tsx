import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Home, { metadata } from "@/app/(home)/page";
import { GET as actions } from "@/app/api/mcp/actions/server-card/route";
import { GET as docs } from "@/app/api/mcp/server-card/route";
import { GET as agent } from "@/app/api/well-known/agent-card/route";
import { GET as catalog } from "@/app/api/well-known/ai-catalog/route";
import { GET as ard } from "@/app/api/well-known/ard/route";
import { GET as legacyActions } from "@/app/api/well-known/mcp-actions-server-card/route";
import { GET as legacyDocs } from "@/app/api/well-known/mcp-server-card/route";
import { GET as llms } from "@/app/llms.txt/route";
import { GET as pricing } from "@/app/pricing.md/route";
import { SITE_FACTS } from "@/lib/generated/site-facts";

vi.mock("next/navigation", () => ({
	useRouter: () => ({}),
	usePathname: () => "/",
	useSearchParams: () => new URLSearchParams(),
}));

// Supply section landings without loading the compiled MDX tree.
vi.mock("@/lib/docs-content", () => {
	const sections = ["skills", "agents", "hooks"];
	return {
		SECTION_ORDER: sections,
		orderedPages: () => sections.map((slug) => ({ slugs: [slug], url: "/docs/" + slug })),
	};
});

// check-docs-facts validates README markers. Check every rendered claim here,
// including conflicting repeats and resources that currently omit totals.
it("keeps public component counts consistent with generated site facts", async () => {
	vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
	const home = document.createElement("div");
	try {
		home.innerHTML = renderToStaticMarkup(await Home());
	} finally {
		vi.unstubAllGlobals();
	}
	// The library walkthrough reports one run and separately counts global hooks.
	home.querySelector("#library")?.remove();
	const cardRequest = (path: string) => new Request("https://orchestkit.dev/api/mcp/" + path);
	const surfaces = {
		home: home.innerHTML.replace(/<[^>]+>/g, " ").replace(/Works in \d+ agents/gi, ""),
		metadata: JSON.stringify(metadata),
		"llms.txt": await llms().text(),
		"pricing.md": await pricing().text(),
		"agent-card": await agent().text(),
		"docs MCP": await docs(cardRequest("server-card")).text(),
		"actions MCP": await actions(cardRequest("actions/server-card")).text(),
		"legacy docs MCP": await legacyDocs().text(),
		"legacy actions MCP": await legacyActions().text(),
		"ai-catalog": await catalog().text(),
		"ard.json": await ard().text(),
	};
	const all = ["skills", "agents", "hooks"];
	const required: Record<string, string[]> = {
		home: all, metadata: all, "llms.txt": all, "pricing.md": all, "agent-card": all,
		"legacy docs MCP": ["skills", "agents"],
	};
	// These publish no totals today, so prove that the body is the real one.
	for (const name of ["docs MCP", "actions MCP", "legacy actions MCP"] as const) {
		expect.soft(surfaces[name], name).toMatch(/"name":\s*"[^"]+"/);
	}
	for (const name of ["ai-catalog", "ard.json"] as const) {
		expect.soft(surfaces[name], name).toMatch(/"entries":\s*\[\s*\{/);
	}
	for (const [name, text] of Object.entries(surfaces)) {
		for (const noun of ["skills", "agents", "hooks"] as const) {
			const claim = new RegExp(
				String.raw`\b(\d+)\s+(?:(?:reusable|specialist|lifecycle|Claude Code|OrchestKit)\s+)?${noun}\b`,
				"gi",
			);
			const matches = [...text.matchAll(claim)];
			if (required[name]?.includes(noun)) {
				expect.soft(matches.length, name + " missing " + noun).toBeGreaterThan(0);
			}
			for (const [label, value] of matches) {
				expect.soft(Number(value), name + " says " + label).toBe(SITE_FACTS[noun].total);
			}
		}
	}
});
