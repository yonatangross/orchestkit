import { describe, expect, it } from "vitest";
import { SLASH_COMMANDS } from "@/lib/slash-commands";
import {
	docsLandingMarkdown,
	isDocsLandingSlug,
} from "@/lib/docs-landing-markdown";

describe("docs landing markdown twins", () => {
	it("recognizes only mcp, sdk and commands", () => {
		expect(isDocsLandingSlug("mcp")).toBe(true);
		expect(isDocsLandingSlug("sdk")).toBe(true);
		expect(isDocsLandingSlug("commands")).toBe(true);
		expect(isDocsLandingSlug("mcp-servers")).toBe(false);
	});

	it("keeps OrchestKit in the H1 and frontmatter title", () => {
		for (const slug of ["mcp", "sdk", "commands"] as const) {
			const md = docsLandingMarkdown(slug);
			const h1 = md.split("\n").find((l) => l.startsWith("# ")) as string;
			const title = md.split("\n").find((l) => l.startsWith("title: ")) as string;
			expect(h1).toContain("OrchestKit");
			expect(title).toContain("OrchestKit");
			expect(md).toContain(
				`canonical: "https://orchestkit.dev/docs/${slug}"`,
			);
		}
	});

	it("lists every slash command in the commands twin, from the page's own list", () => {
		const md = docsLandingMarkdown("commands");
		expect(SLASH_COMMANDS.length).toBeGreaterThan(0);
		for (const skill of SLASH_COMMANDS) {
			expect(md).toContain(`/ork:${skill.name}`);
		}
	});
});
