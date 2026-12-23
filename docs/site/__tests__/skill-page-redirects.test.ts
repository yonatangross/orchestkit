// A skill reference page is a folder (index plus references and rules pages)
// only while it is over the generator's byte budget. review-pr fell back under
// it in 13.0.0: it is ONE page again, with its references on it. The site redirects the sub-URLs of every skill the build wrote
// as ONE page to that page, and must leave the real pages of a folder alone.

import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, match } from "next/dist/compiled/path-to-regexp";
import { siteRedirects } from "@/lib/site-redirects.mjs";
import { singlePageSkillSlugs } from "@/lib/skill-page-slugs.mjs";

type Redirect = {
	source: string;
	destination: string;
	has?: unknown[];
	permanent?: boolean;
};

const SKILLS = "/docs/reference/skills";
const CONTENT = join(process.cwd(), "content/docs/reference/skills");

// The canonical-host rules only (no `has` host condition).
// The same call next.config.mjs makes.
const CANONICAL_RULES = (siteRedirects(singlePageSkillSlugs()) as Redirect[]).filter((r) => !r.has);

function redirectFor(path: string): { to: string; permanent: boolean | undefined } | null {
	for (const rule of CANONICAL_RULES) {
		const m = match(rule.source, { strict: true, decode: decodeURIComponent })(path);
		if (m) {
			return {
				to: compile(rule.destination, { validate: false })(m.params),
				permanent: rule.permanent,
			};
		}
	}
	return null;
}

it.each(["design-import", "design-ship"])("redirects the retired %s page to design-to-code", (slug) => {
	expect(redirectFor(`${SKILLS}/${slug}`)).toEqual({
		to: `${SKILLS}/design-to-code`,
		permanent: true,
	});
	expect(existsSync(join(CONTENT, "design-to-code.mdx"))).toBe(true);
});

describe("review-pr is one page again: its old sub-URLs land on it", () => {
	it.each(["references", "rules"])(`${SKILLS}/review-pr/%s redirects to the page`, (sub) => {
		expect(redirectFor(`${SKILLS}/review-pr/${sub}`)?.to).toBe(`${SKILLS}/review-pr`);
	});

	it("the page exists, no folder shadows it, and it holds the references", () => {
		expect(existsSync(join(CONTENT, "review-pr"))).toBe(false);
		expect(readFileSync(join(CONTENT, "review-pr.mdx"), "utf8")).toMatch(/^## References \(\d+\)$/m);
	});

	it("the page itself does not redirect", () => {
		expect(redirectFor(`${SKILLS}/review-pr`)).toBeNull();
	});
});

describe("the rule follows what the build wrote", () => {
	it("every single-page skill redirects its sub-URLs and the destination is its own page", () => {
		const slugs = singlePageSkillSlugs();
		expect(slugs).toContain("review-pr");
		for (const slug of slugs) {
			expect(redirectFor(`${SKILLS}/${slug}/rules`)?.to).toBe(`${SKILLS}/${slug}`);
			expect(existsSync(join(CONTENT, `${slug}.mdx`))).toBe(true);
		}
	});

	it("a skill that is still a folder keeps its real sub-pages", () => {
		const folders = ["doctor", "implement", "verify", "brainstorm"];
		for (const slug of folders) {
			expect(singlePageSkillSlugs()).not.toContain(slug);
			expect(redirectFor(`${SKILLS}/${slug}/rules`), slug).toBeNull();
			// implement/references is not a page any more (next test).
			if (slug !== "implement") expect(redirectFor(`${SKILLS}/${slug}/references`), slug).toBeNull();
		}
	});

	it("implement's references page is one real page again while the build writes it as one, so its URL does not redirect", () => {
		// The build splits a skill's references per file only past the page byte
		// budget. Implement fell back under it, so references.mdx exists and a
		// redirect would shadow it.
		expect(existsSync(join(CONTENT, "implement/references.mdx"))).toBe(true);
		expect(existsSync(join(CONTENT, "implement/references"))).toBe(false);
		expect(redirectFor(`${SKILLS}/implement/references`)).toBeNull();
	});

	it("reads slugs from a content folder: index and non-mdx files are skipped", () => {
		const dir = mkdtempSync(join(tmpdir(), "skill-pages-"));
		writeFileSync(join(dir, "index.mdx"), "");
		writeFileSync(join(dir, "meta.json"), "{}");
		writeFileSync(join(dir, "alpha.mdx"), "");
		mkdirSync(join(dir, "beta"));
		writeFileSync(join(dir, "beta", "index.mdx"), "");
		expect(singlePageSkillSlugs(dir)).toEqual(["alpha"]);
		expect(singlePageSkillSlugs(join(dir, "missing"))).toEqual([]);
	});
});
