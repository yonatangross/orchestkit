import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { siteOpenGraph } from "@/lib/site-open-graph";

// Pricing and changelog set a page-level openGraph.url. They must spread the
// same base fields as the homepage (type, siteName, images) or shallow merge
// drops them (#5499).

const helperSrc = readFileSync(
	resolve(__dirname, "../lib/site-open-graph.ts"),
	"utf8",
);

describe("shared site openGraph helper", () => {
	it("declares og:type website, siteName, and the shared card image", () => {
		expect(helperSrc).toMatch(/siteName:\s*SITE\.name/);
		expect(helperSrc).toMatch(/type:\s*"website"/);
		expect(helperSrc).toMatch(/url:\s*"\/opengraph-image"/);
	});

	it("returns base fields from siteOpenGraph()", () => {
		const og = siteOpenGraph("https://orchestkit.dev/pricing");
		expect(og.type).toBe("website");
		expect(og.siteName).toBe("OrchestKit");
		expect(og.url).toBe("https://orchestkit.dev/pricing");
		expect(og.images?.[0]).toMatchObject({ url: "/opengraph-image" });
	});
});

describe("pricing and changelog social meta", () => {
	const pricing = readFileSync(
		resolve(__dirname, "../app/(home)/pricing/page.tsx"),
		"utf8",
	);
	const changelog = readFileSync(
		resolve(__dirname, "../app/(home)/changelog/page.tsx"),
		"utf8",
	);

	function expectUsesSharedOpenGraph(src: string, pageLabel: string) {
		expect(src, `${pageLabel} must spread siteOpenGraph`).toMatch(
			/openGraph:\s*siteOpenGraph\s*\(/,
		);
	}

	it("pricing repeats base openGraph fields when setting url", () => {
		expectUsesSharedOpenGraph(pricing, "pricing");
		const og = siteOpenGraph("https://orchestkit.dev/pricing");
		expect(og.type).toBe("website");
		expect(og.siteName).toBeDefined();
		expect(og.images?.length).toBeGreaterThan(0);
	});

	it("changelog repeats base openGraph fields when setting url", () => {
		expectUsesSharedOpenGraph(changelog, "changelog");
		const og = siteOpenGraph("https://orchestkit.dev/changelog");
		expect(og.type).toBe("website");
		expect(og.siteName).toBeDefined();
		expect(og.images?.length).toBeGreaterThan(0);
	});
});