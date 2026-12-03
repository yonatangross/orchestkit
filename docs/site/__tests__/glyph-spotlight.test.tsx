// "glyph orchestkit" had no page of ours built to answer it (2026-12-01). The
// spotlight is that page: these checks keep its name in the H1, its install
// steps equal to HOST_INSTALLS, its visible FAQ equal to the FAQPage data, and
// the three ways in (short URL, home library, reference page) pointing at it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LibraryCatalog } from "@/components/library-catalog";
import { faqPageNode } from "@/components/structured-data";
import { DOCS_PAGE_FAQS, GLYPH_FAQS } from "@/lib/docs-page-faqs";
import { HOST_INSTALLS, isSkillsShHost } from "@/lib/host-installs";
import { docsSearchDescription, docsSearchTitle } from "@/lib/search-copy";
import { siteRedirects } from "@/lib/site-redirects.mjs";

const SLUG = ["skills", "spotlights", "glyph"];
const URL_PATH = `/docs/${SLUG.join("/")}`;
const site = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
const mdx = site("content", "docs", ...SLUG.slice(0, -1), "glyph.mdx");
const front = (key: string) => mdx.match(new RegExp(`^${key}: "(.*)"$`, "m"))?.[1] ?? "";

/** The body of one "### Heading" section. */
function section(heading: string): string {
	const body = mdx.split(`\n### ${heading}\n`)[1];
	expect(body, `section ${heading}`).toBeDefined();
	return (body ?? "").split(/\n##/)[0];
}

describe("glyph spotlight", () => {
	it("names Glyph and OrchestKit in the H1 and the search title", () => {
		expect(front("title")).toBe("Glyph by OrchestKit");
		const title = docsSearchTitle(SLUG, front("title"), front("seoTitle"));
		expect(title).toMatch(/Glyph.*OrchestKit/);
		expect(title.length).toBeGreaterThanOrEqual(30);
		expect(title.length).toBeLessThanOrEqual(60);
	});

	it("keeps its own meta description", () => {
		const description = front("description");
		expect(docsSearchDescription(SLUG, description)).toBe(description);
	});

	it("is listed in the spotlight nav", () => {
		const meta = JSON.parse(site("content", "docs", "skills", "spotlights", "meta.json"));
		expect(meta.pages).toContain("glyph");
	});

	it.each(HOST_INSTALLS.map((spec) => [spec.name, spec] as const))(
		"has install steps for %s",
		(name, spec) => {
			const body = section(name);
			if (isSkillsShHost(spec.id)) {
				expect(body).toContain("npx skills add yonatangross/orchestkit -s glyph\n");
			} else {
				for (const command of spec.commands) expect(body).toContain(command);
			}
		},
	);

	it("shows every FAQ question and answer it declares as FAQPage", () => {
		for (const faq of GLYPH_FAQS) {
			expect(mdx).toContain(`\n### ${faq.question}\n\n${faq.answer}\n`);
		}
		expect(DOCS_PAGE_FAQS[SLUG.join("/")]).toBe(GLYPH_FAQS);
		expect(faqPageNode(GLYPH_FAQS)["@type"]).toBe("FAQPage");
		expect(site("app", "docs", "[[...slug]]", "page.tsx")).toContain("faqPageNode(faqs)");
	});

	it("answers the short URL with a redirect to the spotlight", () => {
		for (const source of ["/skills/glyph", "/skills/glyph/"]) {
			const rule = siteRedirects().find((r) => r.source === source && !("has" in r));
			expect(rule).toMatchObject({ destination: URL_PATH, permanent: false });
		}
	});

	it("is linked from the home library and the reference page source", () => {
		const doc = new DOMParser().parseFromString(
			renderToStaticMarkup(<LibraryCatalog />),
			"text/html",
		);
		expect(doc.querySelector(`#library a[href="${URL_PATH}"]`)?.textContent).toBe(
			"Glyph by OrchestKit",
		);
		expect(site("content", "docs", "reference", "skills", "glyph.mdx")).toContain(
			`](${URL_PATH})`,
		);
	});
});
