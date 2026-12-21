// Search Console, 2026-12: 28 sitemap pages ran a <title> past 60 characters.
// Every generated reference page now fits, whatever its frontmatter title says.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { TITLE_MAX, docsSearchTitle } from "@/lib/search-copy";

const REFERENCE = join(process.cwd(), "content/docs/reference");

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : path.endsWith(".mdx") ? [path] : [];
	});
}

// These two comments promise the product name in the title itself, not only in
// the "| OrchestKit" suffix the layout appends.
describe("pages that must lead with the product name", () => {
	const APP = join(process.cwd(), "app/(home)");
	for (const page of ["developers", "api-policy"]) {
		it(`${page} title names OrchestKit and fits ${TITLE_MAX} with the suffix`, () => {
			const src = readFileSync(join(APP, page, "page.tsx"), "utf8");
			const title = /^\s*title:\s*"([^"]+)",/m.exec(src)?.[1] ?? "";
			expect(title).toMatch(/^OrchestKit /);
			expect(`${title} | OrchestKit`.length).toBeLessThanOrEqual(TITLE_MAX);
		});
	}
});

describe("reference page titles", () => {
	for (const file of walk(REFERENCE)) {
		const src = readFileSync(file, "utf8");
		const title = /^title:\s*(.*)$/m.exec(src)?.[1]?.replace(/^"|"$/g, "") ?? "";
		const seo = /^seoTitle:\s*(.*)$/m.exec(src)?.[1]?.replace(/^"|"$/g, "");
		const slug = ["reference", ...relative(REFERENCE, file).replace(/\.mdx$/, "").replace(/\/index$/, "").split("/")];
		it(`${slug.join("/")} fits ${TITLE_MAX} characters`, () => {
			expect(docsSearchTitle(slug, title, seo).length).toBeLessThanOrEqual(TITLE_MAX);
		});
	}
});

it.each([
	["skill-preapproval", "Managed skill pre-approval"],
	["mcp-pinning-check", "MCP Pinning Check"],
])("renders a complete Doctor reference title for %s", (file, expected) => {
	const slug = ["reference", "skills", "doctor", "references", file];
	const src = readFileSync(join(REFERENCE, ...slug.slice(1)) + ".mdx", "utf8");
	const title = /^title: "(.+)"$/m.exec(src)?.[1];
	expect(title).toBe(`Doctor: ${expected}`);
	expect(docsSearchTitle(slug, title!)).toBe(`${expected} | OrchestKit`);
});
