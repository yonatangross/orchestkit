// @yonatan-hq/analytics HQAnalytics bundles Vercel Analytics, Speed Insights and a page-view tracker that copies
// document.referrer into its body. The layout mounts the site's own SiteAnalytics instead, which passes the
// anonymous filters to each of them (components/site-analytics.tsx).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(__dirname, "..", file), "utf8");

describe("the layout and its analytics senders", () => {
	it("mounts SiteAnalytics and no longer HQAnalytics", () => {
		const layout = read("app/layout.tsx");
		expect(layout).toContain('import { SiteAnalytics } from "@/components/site-analytics";');
		expect(layout).toContain("<SiteAnalytics");
		expect(layout).not.toContain("HQAnalytics");
	});

	it("SiteAnalytics passes the filter to Vercel Analytics and Speed Insights and mounts the tracker", () => {
		const source = read("components/site-analytics.tsx");
		expect(source).toMatch(/<Analytics\s+beforeSend=\{vercelBeforeSend\}/);
		expect(source).toMatch(/<SpeedInsights\s+beforeSend=\{vercelBeforeSend\}/);
		expect(source).toContain("<PageViewTracker");
	});
});
