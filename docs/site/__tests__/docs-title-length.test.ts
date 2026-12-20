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
